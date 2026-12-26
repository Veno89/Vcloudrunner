import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';

const { backups } = await import('../../db/schema.js');
const { BackupRunningError, RuntimeActionRejectedError } = await import('../../server/domain-errors.js');
const { createTestDatabase } = await import('../../test/database.js');
const { DataService } = await import('./data.service.js');

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let directory: string;
before(async () => { database = await createTestDatabase(); directory = await mkdtemp(join(tmpdir(), 'vcr-data-')); });
after(async () => { await database.close(); await rm(directory, { recursive: true }); });

const PROJECT = 'project-1234-5678';
const text = async (content: Readable) => { let all = ''; for await (const part of content) all += String(part); return all; };

function createHarness(options: { backup?: 'ready' | 'failed'; refuse?: string; restart?: boolean } = {}) {
  const calls: string[] = [];
  let busy = 1;
  const service = new DataService(database.db, {
    directory, sleep: async () => undefined, logger: { warn: () => undefined },
    runtime: {
      readDatabase: async (target: object) => Readable.from([JSON.stringify(target)]),
      fillDatabase: async (target: { databaseName: string }, content: Readable) => { calls.push(`fill ${target.databaseName} with ${await text(content)}`); if (options.refuse) throw new RuntimeActionRejectedError('DATABASE_FILE_REFUSED', options.refuse, 409); },
      listFiles: async (volume: string, path: string) => { calls.push(`list ${volume} ${path}`); return { entries: [], more: false, userId: 5 }; },
      writeFile: async (volume: string, input: { name: string; sizeBytes: number; content: Readable }) => { calls.push(`write ${volume} ${input.name} ${input.sizeBytes} ${await text(input.content)}`); }
    } as never,
    backups: { create: async ({ projectIds }: { projectIds: string[] }) => {
      if (busy-- > 0) throw new BackupRunningError();
      calls.push(`backup ${projectIds.join()}`);
      const [row] = await database.db.insert(backups).values({ trigger: 'manual', madeAt: new Date(), sealedKey: 'x', contents: [], status: options.backup ?? 'ready', errorMessage: options.backup === 'failed' ? 'The disk is full.' : null }).returning();
      return row;
    } } as never,
    databasesService: { listProjectDatabases: async () => [{ id: 'db', name: 'main', status: 'ready', databaseName: 'db_shop', username: 'user_shop', connectionHost: 'vcloudrunner-database', serviceNames: ['app', 'mails'] }] } as never,
    projectsService: { getProjectById: async () => ({ id: PROJECT, slug: 'shop', services: [{ name: 'app', kind: 'web', exposure: 'public', sourceRoot: '.', volumes: [{ name: 'uploads', mountPath: '/app/uploads' }] }] }) } as never,
    deploymentsService: {
      listDeployments: async () => [{ serviceName: 'app', status: 'running' }, { serviceName: 'mails', status: 'stopped' }],
      controlServices: async ({ action, serviceName }: { action: string; serviceName: string }) => { calls.push(`${action} ${serviceName}`); if (options.restart === false) throw new Error('no answer'); }
    } as never
  });
  const fill = async (content: string) => {
    await service.fillDatabase(PROJECT, 'db', Readable.from([content]));
    while (!service.readFill('db')!.finishedAt) await new Promise((done) => setTimeout(done, 5));
    return service.readFill('db')!;
  };
  return { service, calls, fill };
}

test('a database is only filled after a good backup, and the application then starts again', async () => {
  const { service, calls, fill } = createHarness();
  assert.deepEqual({ ...await fill('select 1;'), finishedAt: null }, { step: 'done', message: null, finishedAt: null });
  assert.deepEqual(calls, [`backup ${PROJECT}`, 'fill db_shop with select 1;', 'restart app'], 'a stopped service stays stopped');
  assert.deepEqual(await readdir(directory), [], 'the file is gone');
  await assert.rejects(service.fillDatabase(PROJECT, 'db', Readable.from([])), /empty/);

  const failed = createHarness({ backup: 'failed' });
  assert.match((await failed.fill('x')).message!, /nothing was changed\. The disk is full/);
  assert.deepEqual(failed.calls, [`backup ${PROJECT}`]);
  assert.equal((await createHarness({ refuse: 'Line 3 of the file: x' }).fill('x')).message, 'Line 3 of the file: x');
  assert.match((await createHarness({ restart: false }).fill('x')).message!, /was filled, but the application does not start/);
});

test('files are only reached through a folder that the project keeps', async () => {
  const { service, calls } = createHarness();
  const folder = { projectId: PROJECT, serviceName: 'app', volume: 'uploads', path: 'a' };
  assert.deepEqual(await service.listFiles(folder), { entries: [], more: false });
  await service.writeFile({ ...folder, name: 'x.txt', content: Readable.from(['hello']) });
  assert.deepEqual(calls, ['list vcloudrunner-data-project-1234--app-uploads a', 'write vcloudrunner-data-project-1234--app-uploads x.txt 5 hello']);
  await assert.rejects(service.listFiles({ ...folder, volume: 'other' }), { statusCode: 404 });
  await writeFile(join(directory, 'upload-1'), 'x');
  await writeFile(join(directory, 'copy.tar.gz'), 'x');
  await service.removeLeftovers();
  assert.deepEqual(await readdir(directory), ['copy.tar.gz']);
});

test('the way for database programs closes by itself', async () => {
  let time = Date.parse('2026-12-26T18:00:00Z');
  const service = new DataService(database.db, { now: () => time } as never);
  assert.equal((await service.readDatabaseAccess()).openUntil, null);
  assert.equal((await service.setDatabaseAccess(true)).openUntil, '2026-12-27T06:00:00.000Z');
  time += 13 * 60 * 60_000;
  assert.equal((await service.readDatabaseAccess()).openUntil, null);
  time -= 60 * 60_000 * 5;
  assert.equal((await service.setDatabaseAccess(false)).openUntil, null);
});
