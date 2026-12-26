import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { afterEach, beforeEach } from 'node:test';

await import('../test/worker-test-env.js');
const { StorageMaintenance } = await import('./storage-maintenance.js');
const { projectNetworkName } = await import('./app-networks.js');

const id = (digit: string) => `${digit.repeat(8)}-1111-4111-8111-111111111111`;
const PROJECT = id('a');
let root: string;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'vcr-storage-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

function createHarness() {
  const removed: string[] = [];
  const appData = (projectId: string, extra = {}) => ({ 'vcloudrunner.managed': 'true', 'vcloudrunner.role': 'app-data', 'vcloudrunner.project-id': projectId, 'vcloudrunner.service': 'app', ...extra });
  const volumes: Record<string, Record<string, string>> = {
    kept: appData(PROJECT), orphan: appData(id('b'), { 'vcloudrunner.project-name': 'Old shop' }), foreign: { 'com.example': 'x' }, database: { 'com.docker.compose.project': 'vcloudrunner', 'com.docker.compose.volume': 'apps_postgres_data' }
  };
  const Labels = { 'vcloudrunner.managed': 'true' };
  const images = [
    { Id: '1', RepoTags: [`vcloudrunner/shop:${id('1')}`], Labels, Size: 500, SharedSize: 300 },
    { Id: '2', RepoTags: [`vcloudrunner/shop:${id('2')}`], Labels, Size: 900, SharedSize: 300 },
    { Id: '3', RepoTags: [`vcloudrunner/new:${id('3')}`], Labels, Size: 100, SharedSize: 0 },
    // Made by an early version of the platform, which set no labels.
    { Id: '6', RepoTags: [`vcloudrunner/shop:${id('9')}`], Labels: null, Size: 1_000, SharedSize: 0 },
    { Id: '4', RepoTags: ['vcloudrunner-platform/api'], Size: 50, SharedSize: 0 },
    { Id: '5', RepoTags: ['postgres:16', 'vcloudrunner/notes:latest'], Size: 5_000, SharedSize: 0 }
  ];
  const service = new StorageMaintenance(
    {
      df: async () => ({ Images: images, Volumes: Object.entries(volumes).map(([Name, Labels]) => ({ Name, Labels, UsageData: { Size: 10 } })), BuildCache: [{ Size: 70, InUse: false, Shared: false }] }),
      listImages: async () => images,
      getVolume: (name: string) => ({ inspect: async () => ({ Labels: volumes[name] }), remove: async () => { removed.push(`volume ${name}`); } })
    } as never,
    {
      listProjectIds: async () => [PROJECT],
      listStoredImages: async () => [`vcloudrunner/shop:${id('1')}`],
      listActiveDeploymentIds: async () => [id('3')],
      listSnapshotIds: async () => [id('5')]
    },
    { removeImage: async (tag) => { removed.push(tag); } },
    { listProjectNetworks: async () => [projectNetworkName(PROJECT), 'vcloudrunner-project-old'], removeByName: async (name) => { removed.push(name); } },
    { snapshots: join(root, 'snapshots'), builds: join(root, 'builds'), backups: join(root, 'backups') }
  );
  return { service, removed };
}

test('usage separates versions, leftovers and files of deleted projects', async () => {
  const usage = await createHarness().service.usage();
  assert.deepEqual(usage.versions, { count: 4, bytes: 1_900 });
  assert.deepEqual(usage.leftovers, { count: 1, bytes: 600 });
  assert.equal(usage.platformBytes, 50);
  assert.equal(usage.databaseBytes, 10);
  assert.equal(usage.buildCacheBytes, 70);
  assert.deepEqual(usage.files.map((file) => [file.volume, file.projectExists, file.projectName]), [['kept', true, null], ['orphan', false, 'Old shop']]);
});

test('cleaning up removes only own leftovers and never stored files', async () => {
  const { service, removed } = createHarness();
  await mkdir(join(root, 'snapshots'));
  await mkdir(join(root, 'builds', id('3')), { recursive: true });
  await mkdir(join(root, 'builds', id('7')));
  for (const name of [`${id('5')}.tar.gz`, `${id('6')}.tar.gz`, 'readme.txt']) await writeFile(join(root, 'snapshots', name), 'x');

  assert.deepEqual(await service.cleanUp(), { versions: 1, networks: 1, copies: 2 });
  assert.deepEqual(removed, [`vcloudrunner/shop:${id('2')}`, 'vcloudrunner-project-old']);
  assert.deepEqual((await readdir(join(root, 'snapshots'))).sort(), [`${id('5')}.tar.gz`, 'readme.txt'].sort());
  assert.deepEqual(await readdir(join(root, 'builds')), [id('3')]);
});

test('leftovers are removed soon after a start and then once a day', async (t) => {
  let time = 1_000_000;
  t.mock.method(Date, 'now', () => time);
  const { service, removed } = createHarness();
  const counts: number[] = [];
  for (const minutes of [0, 11, 60, 24 * 60]) {
    time += minutes * 60_000;
    await service.cleanUpDaily();
    counts.push(removed.length);
  }
  assert.deepEqual(counts, [0, 2, 2, 4]);
});

test('stored files can only be deleted after their project', async () => {
  const { service, removed } = createHarness();
  await assert.rejects(service.removeLeftoverFiles('kept'), { code: 'FILES_IN_USE' });
  await assert.rejects(service.removeLeftoverFiles('foreign'), { code: 'NOT_FOUND' });
  await service.removeLeftoverFiles('orphan');
  assert.deepEqual(removed, ['volume orphan']);
});
