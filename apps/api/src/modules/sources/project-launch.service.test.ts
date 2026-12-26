import assert from 'node:assert/strict';
import test from 'node:test';

const { ProjectLaunchService, createSlug, localAppUrl } = await import('./project-launch.service.js');

test('addresses are made from names in any language', () => {
  assert.equal(createSlug('Räksmörgås & Co'), 'raksmorgas-co');
  assert.equal(createSlug('  My App!! '), 'my-app');
  assert.equal(createSlug('日本'), 'app');
  assert.equal(createSlug('api'), 'app-api');
  assert.equal(createSlug('x'), 'app-x');
  assert.ok(createSlug('a'.repeat(100)).length <= 40);
  assert.equal(localAppUrl('shop'), 'http://shop.localhost');
});

function createLaunch(options: { takenSlugs?: string[]; databaseError?: Error; databaseStatus?: string; deployError?: Error; deployments?: Array<{ status: string }> } = {}) {
  const calls: Array<[string, unknown]> = [];
  const service = new ProjectLaunchService(
    { select: () => ({ from: () => ({ where: async () => (options.takenSlugs ?? []).map((slug) => ({ slug })) }) }) } as never,
    {
      createProject: async (input: { slug: string }) => { calls.push(['project', input.slug]); return { id: 'p1', slug: input.slug } as never; },
      removeProject: async (input: unknown) => { calls.push(['remove', input]); }
    } as never,
    { upsert: async (_id: string, key: string, value: string) => { calls.push([key, value]); } } as never,
    { createProjectDatabase: async (input: { envKey: string }) => { if (options.databaseError) throw options.databaseError; calls.push(['database', input.envKey]); return { status: options.databaseStatus ?? 'ready', statusDetail: 'The server did not answer.' }; } } as never,
    {
      deployAllServices: async (input: { sourceSnapshotId?: string }) => { calls.push(['deploy', input.sourceSnapshotId]); if (options.deployError) throw options.deployError; return []; },
      listDeployments: async () => options.deployments ?? []
    } as never,
    {
      requireOwned: async () => ({ id: 's1', status: 'ready', projectId: null, folderId: 'f', folderPath: 'D:\\Kod\\Butik' }),
      readEnvironment: () => ({ SMTP_HOST: 'mail.example.com' }),
      attachToProject: async () => { calls.push(['attached', null]); }
    } as never,
    { syncRoutes: async () => undefined } as never
  );
  const launch = () => service.launch({
    userId: 'u1', name: 'Butik', correlationId: 'c',
    source: { type: 'folder', importId: 's1' },
    services: [],
    settings: [
      { key: 'JWT_SECRET', from: 'generated' }, { key: 'SMTP_HOST', from: 'folder' }, { key: 'MISSING', from: 'folder' },
      { key: 'APP_URL', from: 'app-url' }, { key: 'MODE', from: 'value', value: 'live' }
    ],
    databases: [{ name: 'main', envKey: 'DATABASE_URL', serviceNames: ['app'] }]
  });
  return { launch, calls };
}

test('launching prepares settings and the database before the first deployment', async () => {
  const { launch, calls } = createLaunch({ takenSlugs: ['butik', 'butik-2'] });
  await launch();

  assert.deepEqual(calls.map(([name]) => name), ['project', 'JWT_SECRET', 'SMTP_HOST', 'APP_URL', 'MODE', 'database', 'deploy', 'attached']);
  const values = Object.fromEntries(calls);
  assert.equal(values.project, 'butik-3');
  assert.match(String(values.JWT_SECRET), /^[0-9a-f]{64}$/);
  assert.equal(values.SMTP_HOST, 'mail.example.com');
  assert.equal(values.APP_URL, 'http://butik-3.localhost');
  assert.equal(values.deploy, 's1');
});

test('nothing is started when the database could not be created', async () => {
  const { launch, calls } = createLaunch({ databaseStatus: 'failed' });
  await assert.rejects(launch(), { code: 'PROJECT_DATABASE_NOT_CREATED', message: 'The database could not be created, so nothing was started. The server did not answer.' });
  assert.ok(!calls.some(([name]) => name === 'deploy'));
  assert.deepEqual(calls.at(-1), ['remove', { projectId: 'p1', deleteData: true }]);
});

test('a first deployment that cannot start leaves no project, and the folder can be used again', async () => {
  const { launch, calls } = createLaunch({ deployError: new Error('the disk is full'), deployments: [{ status: 'failed' }] });
  await assert.rejects(launch(), /disk is full/);
  assert.deepEqual(calls.at(-1), ['remove', { projectId: 'p1', deleteData: true }]);
  assert.ok(!calls.some(([name]) => name === 'attached'));
});

test('a project stays when only one of its services could not start', async () => {
  const { launch, calls } = createLaunch({ deployError: new Error('queue unavailable'), deployments: [{ status: 'building' }, { status: 'failed' }] });
  assert.equal((await launch()).project.id, 'p1');
  assert.equal(calls.at(-1)?.[0], 'attached');
});

test('a failed preparation leaves nothing behind', async () => {
  const { launch, calls } = createLaunch({ databaseError: new Error('no database') });
  await assert.rejects(launch(), /no database/);
  assert.deepEqual(calls.at(-1), ['remove', { projectId: 'p1', deleteData: true }]);
});
