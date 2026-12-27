// A small client for the end-to-end tests. It uses the platform the way the dashboard and the
// folder helper do, so nothing of the real path is skipped.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import http from 'node:http';
import { join, relative, sep } from 'node:path';
import { createGzip } from 'node:zlib';

import tar from 'tar-stream';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Sends a request to this computer under any host name, without needing DNS. A connection that is opened while the
 * proxy takes over a new configuration can be cut off. Browsers then load the page once more, and so does this.
 */
export async function request(port, host, path = '/', options = {}) {
  try {
    return await send(port, host, path, options);
  } catch (error) {
    if (options.once || (options.method ?? 'GET') !== 'GET' || !['ECONNRESET', 'EPIPE'].includes(error.code)) throw error;
    return send(port, host, path, options);
  }
}

function send(port, host, path, options) {
  return new Promise((resolve, reject) => {
    const outgoing = http.request({ host: '127.0.0.1', port, path, agent: false, method: options.method ?? 'GET', headers: { host, ...options.headers }, timeout: options.timeout ?? 200_000 }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', reject);
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('timeout')));
    outgoing.on('error', reject);
    if (options.body?.pipe) options.body.pipe(outgoing);
    else outgoing.end(options.body);
  });
}

export class Platform {
  constructor({ dashboardPort, appsPort, helperToken }) {
    Object.assign(this, { dashboardPort, appsPort, helperToken, token: null, userId: null, imports: Promise.resolve() });
  }

  async api(method, path, body) {
    const response = await request(this.dashboardPort, 'api.localhost', `/v1${path}`, {
      method,
      headers: { ...(this.token ? { authorization: `Bearer ${this.token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const payload = response.text ? JSON.parse(response.text) : {};
    if (response.status >= 400) throw Object.assign(new Error(`${payload.code}: ${payload.message}`), { status: response.status, code: payload.code });
    return payload.data;
  }

  async signIn(email, password) {
    const { registrationOpen } = await this.api('GET', '/auth/setup');
    const session = registrationOpen
      ? await this.api('POST', '/auth/register', { name: 'End-to-end test', email, password })
      : await this.api('POST', '/auth/login', { email, password });
    this.token = session.token;
    this.userId = session.viewer.userId;
  }

  helper(method, path, body, type = 'application/json', extra = {}) {
    return request(this.dashboardPort, 'localhost', `/agent/v1${path}`, { method, body, headers: { authorization: `Bearer ${this.helperToken}`, 'content-type': type, ...extra } });
  }

  /** The raw bytes of an answer for the folder helper. */
  download(path) {
    return new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: this.dashboardPort, path, agent: false, headers: { host: 'localhost', authorization: `Bearer ${this.helperToken}` } }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      }).on('error', reject);
    });
  }

  /** Starts something with `trigger` and answers the request of this kind to the folder helper. */
  helperTask(kind, trigger, answer) {
    const result = this.imports.then(async () => {
      let waiting = this.helper('POST', '/poll', '{}');
      await sleep(150);
      await trigger();
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const { text } = await waiting;
        const task = Object.fromEntries(text.split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
        if (task.kind === kind) return answer(task);
        // Older backups of the installation may be waiting to be copied as well.
        if (task.kind) await this.helper('POST', `/backup-tasks/${task.id}/result`, '{"status":"failed","message":"Not copied by the test"}');
        waiting = this.helper('POST', '/poll', '{}');
      }
      throw new Error(`The folder helper was not asked for ${kind}`);
    });
    this.imports = result.catch(() => undefined);
    return result;
  }

  async waitForBackup(id, timeoutSeconds = 60) {
    for (let attempt = 0; attempt < timeoutSeconds * 2; attempt += 1) {
      const backup = (await this.api('GET', '/backups')).backups.find((item) => item.id === id);
      if (backup && !backup.step) return backup;
      await sleep(500);
    }
    throw new Error('The backup did not finish');
  }

  async waitForRestore(id, timeoutSeconds = 120) {
    for (let attempt = 0; attempt < timeoutSeconds * 2; attempt += 1) {
      const restore = (await this.api('GET', '/backups')).restores.find((item) => item.id === id);
      if (restore?.status !== 'running') return restore;
      await sleep(500);
    }
    throw new Error('The restore did not finish');
  }

  /** One at a time, because there is only one folder helper on a computer. */
  importFolder(...input) {
    const result = this.imports.then(() => this.deliverFolder(...input));
    this.imports = result.catch(() => undefined);
    return result;
  }

  /** Imports a folder: asks for it like the dashboard, and delivers it like the folder helper. */
  async deliverFolder(folder, input = {}, entries = null) {
    // The first call makes the helper known to the platform, and its answer is the task itself.
    // Notifications, and tasks of a test run that was interrupted, may be waiting in front of it.
    let waiting = this.helper('POST', '/poll', '{}');
    await sleep(150);
    const { id } = await this.api('POST', '/folder-imports', input);
    for (;;) {
      const { text } = await waiting;
      if (text.startsWith(`id=${id}\n`)) break;
      if (!text) throw new Error('Another folder helper took the task. Stop it before running these tests.');
      waiting = this.helper('POST', '/poll', '{}');
    }

    const folderId = createHash('md5').update(folder).digest('hex');
    await this.helper('POST', `/tasks/${id}/folder`, JSON.stringify({ folderId, name: folder.split(sep).at(-1), path: folder }));
    const pack = tar.pack();
    const upload = this.helper('PUT', `/tasks/${id}/content`, pack.pipe(createGzip()), 'application/gzip', { 'transfer-encoding': 'chunked' });
    for (const [name, content] of entries ?? await listFiles(folder)) pack.entry({ name }, content);
    pack.finalize();
    const { status } = await upload;
    if (status < 400) await this.helper('POST', `/tasks/${id}/result`, JSON.stringify({ status: 'done' }));
    return this.api('GET', `/folder-imports/${id}`);
  }

  /** What the review page of the dashboard would send when nothing is changed. */
  async launch(source, overrides = {}) {
    const { analysis } = source;
    const chosen = analysis.candidates.filter((candidate) => analysis.recommended.includes(candidate.id));
    const services = chosen.map((candidate, index) => ({
      name: candidate.name, kind: candidate.kind, sourceRoot: candidate.root, exposure: index === (overrides.publicIndex ?? 0) ? 'public' : 'internal',
      build: candidate.build, runtime: { containerPort: candidate.port, memoryMb: 512, cpuMillicores: 2000 }, ...(candidate.volumes.length ? { volumes: candidate.volumes } : {})
    }));
    const { project } = await this.api('POST', '/launch', {
      name: overrides.name ?? analysis.suggestedName, source: { type: 'folder', importId: source.id }, services,
      settings: overrides.settings ?? [],
      ...(analysis.redis ? { redis: { envKey: analysis.redis.envKey } } : {}),
      databases: analysis.database ? [{ name: 'main', envKey: analysis.database.envKey, serviceNames: services.map((service) => service.name), verifyTls: overrides.verifyTls ?? false }] : []
    });
    return project;
  }

  async deployments(projectId) {
    return this.api('GET', `/projects/${projectId}/deployments`);
  }

  async waitForDeployment(projectId, timeoutSeconds = 240) {
    for (let second = 0; second < timeoutSeconds; second += 1) {
      const list = await this.deployments(projectId);
      if (list.length > 0 && !list.some((item) => ['queued', 'building'].includes(item.status))) return list;
      await sleep(1_000);
    }
    throw new Error(`The deployment did not finish within ${timeoutSeconds} seconds`);
  }

  open(slug, path = '/', options = {}) {
    return request(this.appsPort, `${slug}.localhost`, path, options);
  }
}

export async function listFiles(folder, directory = folder) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(folder, path));
    else files.push([relative(folder, path).split(sep).join('/').normalize('NFC'), await readFile(path)]);
  }
  return files;
}
