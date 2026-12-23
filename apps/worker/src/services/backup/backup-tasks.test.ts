import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test, { afterEach, beforeEach } from 'node:test';

import type { BackupAbout, BackupTaskInput } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

await import('../../test/worker-test-env.js');
const { env } = await import('../../config/env.js');
const { openJson } = await import('@vcloudrunner/shared-types/sealed');
const { BackupTasks } = await import('./backup-tasks.js');
const { createRolesStatement } = await import('./database-copies.js');

const SNAPSHOT = '11111111-1111-4111-8111-111111111111';
const dataKey = 'ab'.repeat(32);
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'vcr-tasks-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

const about = {
  version: 1, createdAt: '2026-01-01T00:00:00Z',
  projects: [{ id: 'p', name: 'Shop', settings: [{ key: 'TOKEN', value: 'secret' }], databases: [{ databaseName: 'shop', username: 'shop_user', server: 'apps', item: 0 }], files: [{ serviceName: 'app', name: 'uploads', item: 1 }], sourceItem: 2 }]
} as unknown as BackupAbout;
const create: BackupTaskInput = {
  kind: 'create', backupId: 'one', dataKey, recovery: null, about,
  items: [{ type: 'database', databaseName: 'shop', username: 'shop_user', server: 'apps' }, { type: 'files', volumeName: 'v', projectId: 'p' }, { type: 'source', snapshotId: SNAPSHOT }]
};

async function text(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString();
}

function createHarness(options: { dumpIsBroken?: boolean } = {}) {
  const calls: string[] = [];
  const folder = () => { const pack = tar.pack(); pack.entry({ name: './photo.jpg' }, 'photo'); pack.finalize(); return pack as unknown as Readable; };
  const tasks = new BackupTasks(
    {
      readRoles: async () => [{ name: 'shop_app', canLogin: false, passwordHash: null, memberOf: [], canConnect: true }],
      dump: async (_database, consume) => consume(Readable.from([Buffer.from('dump of shop')])),
      tryRestore: async (content) => { await text(content); if (options.dumpIsBroken) throw new Error('unexpected end of file'); return 7; },
      restore: async (content, target) => { calls.push(`database ${target.databaseName} for ${target.username} instead of ${target.previousUsername}: ${await text(content)}`); }
    },
    { read: async (_input, consume) => consume(folder()), restore: async (content, target) => { calls.push(`files ${target.volumeName}: ${(await text(content)).includes('photo')}`); } },
    { backups: root, snapshots: root }
  );
  const run = async (input: BackupTaskInput) => {
    const id = tasks.start(input);
    while (tasks.get(id)!.state === 'running') await new Promise((done) => setTimeout(done, 5));
    return tasks.get(id)!;
  };
  return { run, calls };
}

test('a backup is made, checked, opened and restored somewhere else', async () => {
  await writeFile(join(root, `${SNAPSHOT}.tar.gz`), 'folder copy');
  const { run, calls } = createHarness();
  const created = await run(create);
  assert.equal(created.state, 'done', JSON.stringify(created.error));
  assert.deepEqual((created.result as { check: unknown }).check, { databases: [{ databaseName: 'shop', tables: 7 }], files: 1 });

  const opened = (await run({ kind: 'open', backupId: 'one' })).result as { state: string; sealedAbout: string };
  assert.equal(opened.state, 'open');
  assert.equal(openJson<BackupAbout>(env.ENCRYPTION_KEY, opened.sealedAbout).projects[0]!.databases[0]!.roles![0]!.name, 'shop_app');

  const copy = '22222222-2222-4222-8222-222222222222';
  const restored = await run({
    kind: 'restore', backupId: 'one', dataKey,
    targets: [
      { item: 0, type: 'database', databaseName: 'copy', username: 'copy_user', previousUsername: 'shop_user', roles: [] },
      { item: 1, type: 'files', volumeName: 'new-volume', projectId: 'n', projectName: 'Copy', serviceName: 'app' },
      { item: 2, type: 'source', snapshotId: copy }
    ]
  });
  assert.equal(restored.state, 'done', JSON.stringify(restored.error));
  assert.deepEqual(calls, ['database copy for copy_user instead of shop_user: dump of shop', 'files new-volume: true']);
  assert.equal(await readFile(join(root, `${copy}.tar.gz`), 'utf8'), 'folder copy');
});

test('a backup whose database cannot be restored is not kept', async () => {
  const { run } = createHarness({ dumpIsBroken: true });
  const result = await run(create);
  assert.equal(result.state, 'failed');
  assert.match(result.error!.message, /unexpected end/);
  assert.deepEqual(await readdir(root), []);
});

test('existing database users are never changed by a restore', () => {
  const statement = createRolesStatement({ databaseName: 'copy', username: 'copy_user', roles: [{ name: 'reader', canLogin: true, passwordHash: "x'; drop table users; --", memberOf: ['base'], canConnect: true }] });
  assert.match(statement, /if not exists .*'reader'.* create role "reader" login; end if;/);
  assert.doesNotMatch(statement, /drop table|alter role/);
  assert.match(statement, /grant "base" to "reader"/);
});
