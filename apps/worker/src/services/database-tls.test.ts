import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { DatabaseTls } = await import('./database-tls.js');

test('the database server gets a certificate that applications can verify, and keeps it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vcr-tls-'));
  const files = new Map<string, string>();
  const statements: string[] = [];
  let sslOn = false;
  const runtime = {
    exec: async (_id: string, command: string[]) => {
      if (command[0] === 'cat') return { exitCode: files.has('vcloudrunner.crt') ? 0 : 1, output: files.get('vcloudrunner.crt') ?? 'No such file' };
      const statement = command.at(-1)!;
      if (statement === 'show ssl') return { exitCode: 0, output: sslOn ? 'on\n' : 'off\n' };
      statements.push(statement);
      if (statement.includes('ssl = on')) sslOn = true;
      return { exitCode: 0, output: '' };
    },
    putFiles: async (_id: string, _directory: string, items: Array<{ name: string; content: string; mode: number }>) => {
      items.forEach((item) => { assert.equal(item.mode, 0o600); files.set(item.name, item.content); });
    }
  } as never;

  try {
    assert.equal(await new DatabaseTls(runtime, directory).apply('db'), true);
    const authority = new X509Certificate(await new DatabaseTls(runtime, directory).getAuthorityCertificate());
    const server = new X509Certificate(files.get('vcloudrunner.crt')!);
    assert.ok(server.verify(authority.publicKey));
    assert.equal(server.checkHost('vcloudrunner-database'), 'vcloudrunner-database');
    assert.equal(server.checkHost('postgres'), undefined);
    assert.equal(authority.ca, true);
    assert.equal(statements.at(-1), 'select pg_reload_conf()');

    // A second start, with a new process, changes nothing.
    assert.equal(await new DatabaseTls(runtime, directory).apply('db'), false);
    assert.equal(await readFile(join(directory, 'server.crt'), 'utf8'), files.get('vcloudrunner.crt'));
  } finally {
    await rm(directory, { recursive: true });
  }
});
