import assert from 'node:assert/strict';
import test from 'node:test';

const { FolderImportsService, isBuiltByDockerfile } = await import('./folder-imports.service.js');

const service = (values: Record<string, unknown>) => ({ name: 'app', kind: 'web', sourceRoot: '.', exposure: 'public', runtime: { containerPort: 3000, memoryMb: 512, cpuMillicores: 500 }, ...values });
const dockerfile = { kind: 'dockerfile', dockerfilePath: 'Dockerfile' };

test('.dockerignore counts only when the own Dockerfile in the main folder builds everything', () => {
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile })]), true);
  // A finished image next to it, such as Redis, is not built at all.
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile }), service({ name: 'redis', kind: 'worker', exposure: 'internal', image: 'redis:7-alpine' })]), true);
  assert.equal(isBuiltByDockerfile([service({ build: { kind: 'static' } })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile }), service({ name: 'site', build: { kind: 'static' } })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile, sourceRoot: 'server' })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: { kind: 'dockerfile', dockerfilePath: 'docker/Dockerfile' } })]), false);
  assert.equal(isBuiltByDockerfile([service({})]), false);
});

test('only an update looks for new commits, unless the person wants the folder as it is', async () => {
  const tasks: Array<{ folderId: string | null; fields?: Record<string, string> }> = [];
  const db = {
    query: { projects: { findFirst: async () => ({ id: 'p1', sourceFolderId: 'f1', services: [service({ build: dockerfile })] }) } },
    insert: () => ({ values: (values: object) => ({ returning: async () => [{ id: 'i1', ...values }] }) })
  };
  const imports = new FolderImportsService(
    db as never,
    { isConnected: () => true, enqueue: (task: never) => tasks.push(task) } as never,
    { snapshotDirectory: 'unused', logger: console, runsAlready: async () => false, deploySnapshot: async () => undefined }
  );

  await imports.start({ userId: 'u1', projectId: 'p1' });
  await imports.start({ userId: 'u1', projectId: 'p1', chooseFolder: true });
  await imports.start({ userId: 'u1', projectId: 'p1', folderAsItIs: true });
  await imports.start({ userId: 'u1' });
  assert.deepEqual(tasks.map(({ folderId, fields }) => [folderId, fields]), [
    ['f1', { dockerIgnore: 'yes', fetchChanges: 'yes' }],
    [null, { dockerIgnore: 'yes', fetchChanges: 'yes' }],
    ['f1', { dockerIgnore: 'yes' }],
    [null, {}]
  ]);
});

test('nothing is built when the running version is the same, unless the person wants it', async () => {
  const deployed: string[] = [];
  const stored: Array<Record<string, unknown>> = [];
  let record: Record<string, unknown> = {};
  const db = {
    query: {
      projects: { findFirst: async () => ({ id: 'p1', sourceFolderId: 'f1', services: [service({ build: dockerfile })] }) },
      sourceSnapshots: { findFirst: async () => record }
    },
    insert: () => ({ values: (values: object) => ({ returning: async () => [record = { id: 'i1', contentHash: 'same', ...values }] }) }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { if (values.status) stored.push(values); } }) })
  };
  const imports = new FolderImportsService(
    db as never,
    { isConnected: () => true, enqueue: () => undefined } as never,
    {
      snapshotDirectory: 'unused', logger: { warn: () => undefined, error: () => undefined },
      runsAlready: async (projectId, contentHash) => projectId === 'p1' && contentHash === 'same',
      deploySnapshot: async ({ snapshotId }) => { deployed.push(snapshotId); }
    }
  );
  const update = async (input: object = {}, hash = 'same') => {
    await imports.start({ userId: 'u1', projectId: 'p1', ...input });
    record.contentHash = hash;
    await imports.finish('i1', { status: 'done', newCommits: 2, changedFiles: 3 });
    const { status, report } = stored.at(-1) as { status: string; report: { newCommits: number; changedFiles: number } };
    assert.deepEqual([report.newCommits, report.changedFiles], [2, 3]);
    return [status, deployed.splice(0).length];
  };

  assert.deepEqual(await update(), ['unchanged', 0]);
  assert.deepEqual(await update({}, 'other'), ['ready', 1]);
  assert.deepEqual(await update({ evenIfUnchanged: true }), ['ready', 1]);
  assert.deepEqual(await update({ noCache: true }), ['ready', 1]);
});
