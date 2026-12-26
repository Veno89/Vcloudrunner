import { X509Certificate } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import forge from 'node-forge';

import { APP_DATABASE_HOST } from './app-networks.js';
import type { ContainerRuntimeManager } from './runtime/container-runtime-manager.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const AUTHORITY_DAYS = 3650;
const SERVER_DAYS = 800;
const RENEW_BEFORE_MS = 60 * DAY_MS;
const CHECK_EVERY_MS = DAY_MS;
const DATA_DIRECTORY = '/var/lib/postgresql/data';
const POSTGRES_USER_ID = 70;

/** Where applications find the certificate that proves the identity of their database server. */
export const DATABASE_CA_PATH = '/etc/vcloudrunner-database-ca.crt';

interface KeyPair {
  certificate: string;
  key: string;
}

function createCertificate(input: {
  commonName: string;
  days: number;
  issuer?: KeyPair;
  hosts?: string[];
}): KeyPair {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const certificate = forge.pki.createCertificate();
  const subject = [{ name: 'commonName', value: input.commonName }, { name: 'organizationName', value: 'Vcloudrunner' }];
  const issuer = input.issuer
    ? { certificate: forge.pki.certificateFromPem(input.issuer.certificate), key: forge.pki.privateKeyFromPem(input.issuer.key) }
    : null;

  certificate.publicKey = keys.publicKey;
  // The first digit keeps the number positive, as the standard requires.
  certificate.serialNumber = `1${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
  certificate.validity.notBefore = new Date(Date.now() - DAY_MS);
  certificate.validity.notAfter = new Date(Date.now() + input.days * DAY_MS);
  certificate.setSubject(subject);
  certificate.setIssuer(issuer ? issuer.certificate.subject.attributes : subject);
  certificate.setExtensions(issuer
    ? [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: (input.hosts ?? []).map((value) => ({ type: 2, value })) }
      ]
    : [
        { name: 'basicConstraints', cA: true, pathLenConstraint: 0, critical: true },
        { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
        { name: 'subjectKeyIdentifier' }
      ]);
  certificate.sign(issuer?.key ?? keys.privateKey, forge.md.sha256.create());

  return { certificate: forge.pki.certificateToPem(certificate), key: forge.pki.privateKeyToPem(keys.privateKey) };
}

/** Certificates for the application database server, so that `sslmode=verify-full` works. */
export class DatabaseTls {
  private authority: string | null = null;
  private checked: { containerId: string; at: number } | null = null;

  constructor(private readonly runtime: ContainerRuntimeManager, private readonly directory: string, private readonly now: () => number = Date.now) {}

  async getAuthorityCertificate(): Promise<string> {
    this.authority ??= (await this.loadOrCreate('ca', () => createCertificate({ commonName: 'Vcloudrunner database CA', days: AUTHORITY_DAYS }))).certificate;
    return this.authority;
  }

  /**
   * For the regular check. Looking into the server starts two programs there, so that happens once a day
   * and for a new server. A failed attempt does not count.
   */
  async keepCurrent(containerId: string): Promise<boolean> {
    if (this.checked?.containerId === containerId && this.now() - this.checked.at < CHECK_EVERY_MS) {
      return false;
    }
    const changed = await this.apply(containerId);
    this.checked = { containerId, at: this.now() };
    return changed;
  }

  /** Installs the certificate in the running database server. Existing connections are not affected. */
  async apply(containerId: string): Promise<boolean> {
    const authority = await this.loadOrCreate('ca', () => createCertificate({ commonName: 'Vcloudrunner database CA', days: AUTHORITY_DAYS }));
    const server = await this.loadOrCreate('server', () => createCertificate({
      commonName: APP_DATABASE_HOST, days: SERVER_DAYS, issuer: authority, hosts: [APP_DATABASE_HOST]
    }), (pair) => new X509Certificate(pair.certificate).verify(new X509Certificate(authority.certificate).publicKey));

    const installed = await this.runtime.exec(containerId, ['cat', `${DATA_DIRECTORY}/vcloudrunner.crt`], 10_000);
    const active = await this.runtime.exec(containerId, ['psql', '-U', 'postgres', '-Atc', 'show ssl'], 10_000);
    if (installed.output.replace(/\r/g, '').trim() === server.certificate.replace(/\r/g, '').trim() && active.output.trim() === 'on') {
      return false;
    }

    await this.runtime.putFiles(containerId, DATA_DIRECTORY, [
      { name: 'vcloudrunner.crt', content: server.certificate, mode: 0o600, userId: POSTGRES_USER_ID },
      { name: 'vcloudrunner.key', content: server.key, mode: 0o600, userId: POSTGRES_USER_ID }
    ]);
    for (const statement of [
      "alter system set ssl_cert_file = 'vcloudrunner.crt'",
      "alter system set ssl_key_file = 'vcloudrunner.key'",
      'alter system set ssl = on',
      'select pg_reload_conf()'
    ]) {
      const result = await this.runtime.exec(containerId, ['psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAtc', statement], 10_000);
      if (result.exitCode !== 0) {
        throw new Error(`The database server refused its certificate: ${result.output.trim()}`);
      }
    }
    return true;
  }

  private async loadOrCreate(name: string, create: () => KeyPair, isValid: (pair: KeyPair) => boolean = () => true): Promise<KeyPair> {
    const paths = { certificate: join(this.directory, `${name}.crt`), key: join(this.directory, `${name}.key`) };

    try {
      const pair = { certificate: await readFile(paths.certificate, 'utf8'), key: await readFile(paths.key, 'utf8') };
      if (Date.parse(new X509Certificate(pair.certificate).validTo) - Date.now() > RENEW_BEFORE_MS && isValid(pair)) {
        return pair;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    const pair = create();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const [kind, content] of [['key', pair.key], ['certificate', pair.certificate]] as const) {
      await writeFile(`${paths[kind]}.new`, content, { mode: 0o600 });
      await rename(`${paths[kind]}.new`, paths[kind]);
    }
    return pair;
  }
}
