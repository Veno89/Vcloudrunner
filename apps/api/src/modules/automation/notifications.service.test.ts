import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';

const { deployments, platformSettings, projects, scheduledRequests } = await import('../../db/schema.js');
const { createTestDatabase } = await import('../../test/database.js');
const { AnswerCheckService } = await import('./answer-check.service.js');
const { NotificationsService } = await import('./notifications.service.js');
const { UpdateCheckService, findOverdueFixes } = await import('../platform/update-check.service.js');

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let project: Awaited<ReturnType<typeof database.addProject>>;
before(async () => { database = await createTestDatabase(); project = await database.addProject((await database.addUser()).id); });
beforeEach(async () => { await database.db.delete(platformSettings); await database.db.delete(deployments); await database.db.delete(scheduledRequests); });
after(() => database.close());

const MINUTE = 60_000;

function createHarness(options: { connected?: boolean; offline?: boolean } = {}) {
  const state = { time: Date.now(), connected: options.connected ?? true, offline: options.offline ?? false, free: 50 * 1024 ** 3, apps: [] as Array<Record<string, unknown>> };
  const shown: string[] = [];
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  const service = new NotificationsService(
    database.db,
    { isConnected: () => state.connected, getHostMetrics: () => ({ diskFreeBytes: state.free }) as never, enqueue: (task) => { shown.push(task.fields!.title!); } },
    { getOverview: async () => ({ apps: state.apps }) as never }, { warn: () => undefined }, () => state.time,
    async (url, body) => { if (state.offline) throw new Error('no internet'); sent.push({ url, body: body as Record<string, unknown> }); }
  );
  return { service, state, shown, sent, pass: async (minutes: number, answering?: Map<string, boolean>) => { state.time += minutes * MINUTE; await service.tick(answering); } };
}

const failDeployment = (at: number) => database.db.insert(deployments).values({ projectId: project.id, serviceName: 'app', status: 'failed', finishedAt: new Date(at) });

test('a problem reaches the computer and the phone once, and the phone later when there is no internet', async () => {
  const { service, state, shown, sent, pass } = createHarness({ offline: true });
  const { phone } = await service.updateSettings({ phone: { enabled: true } });
  assert.match(phone.topic, /^vcloudrunner-[0-9a-f]{24}$/);
  await failDeployment(state.time + 10_000);
  await pass(1);
  await pass(1);
  assert.deepEqual(shown, ['shop: the update failed']);
  assert.equal(sent.length, 0);
  state.offline = false;
  await pass(1);
  await pass(1);
  assert.deepEqual(sent.map(({ url, body }) => [url, body.topic, body.title]), [['https://ntfy.sh', phone.topic, 'shop: the update failed']]);
});

test('the phone does not need the folder helper, and without both nothing is forgotten', async () => {
  const { service, state, shown, sent, pass } = createHarness({ connected: false });
  await failDeployment(state.time + 10_000);
  await pass(1);
  assert.equal(sent.length + shown.length, 0);
  state.connected = true;
  await pass(5);
  assert.deepEqual(shown, ['shop: the update failed']);

  state.connected = false;
  await service.updateSettings({ phone: { enabled: true, server: 'https://ntfy.example.com/' }, webhook: 'https://discord.com/api/webhooks/1/x' });
  await failDeployment(state.time + 10_000);
  await pass(1);
  assert.deepEqual(sent.map(({ url }) => url), ['https://ntfy.example.com', 'https://discord.com/api/webhooks/1/x']);
  assert.match(String(sent[1]!.body.content), /^\*\*shop: the update failed\*\*/);
});

test('failed tasks, a full disk, crashes with pauses and silent pages are reported, unless somebody does not want to know', async () => {
  const { service, state, shown, pass } = createHarness();
  const [task] = await database.db.insert(scheduledRequests).values({ projectId: project.id, name: 'Reminders', path: '/x', method: 'GET', intervalMinutes: 5, weekday: 1, timeZone: 'UTC', enabled: true, lastRunAt: new Date(state.time + 5_000), lastError: 'The application answered with error 500' }).returning();
  assert.ok(task);
  state.free = 1024 ** 3;
  const app = { deploymentId: 'd1', projectId: project.id, state: 'running', restartCount: 4 };
  state.apps = [app];
  await pass(1, new Map([[project.id, true]]));
  assert.deepEqual(shown, ['shop: "Reminders" did not work', 'The disk is nearly full'], 'crashes from before are not counted');
  for (const count of [5, 6, 7]) { state.apps = [{ ...app, restartCount: count }]; await pass(15); }
  assert.equal(shown.at(-1), 'shop stopped 3 times within an hour');
  await pass(1, new Map([[project.id, false]]));
  assert.equal(shown.at(-1), 'shop does not answer');

  await service.updateSettings({ events: ['backups'] });
  await failDeployment(state.time + 10_000);
  const before = shown.length;
  await pass(1);
  assert.equal(shown.length, before);
});

test('a test says where it did not arrive', async () => {
  const { service, state } = createHarness({ connected: false, offline: true });
  await service.updateSettings({ phone: { enabled: true } });
  assert.deepEqual((await service.test()).problems, ['This computer: the folder helper is not running.', 'Your phone: no internet']);
  state.connected = true;
  state.offline = false;
  assert.deepEqual((await service.test()).problems, []);
});

test('an application counts as silent after three failed checks, and not right after a start', async () => {
  await database.db.update(projects).set({ services: [{ name: 'app', kind: 'web', exposure: 'public', sourceRoot: '.' }] });
  let time = Date.now();
  let status = 200;
  let startedAt = time - 60_000;
  const asked: string[] = [];
  let told: ReadonlyMap<string, boolean> = new Map();
  const check = new AnswerCheckService(database.db, { getOverview: async () => ({ apps: [{ projectId: project.id, serviceName: 'app', state: 'running', startedAt: new Date(startedAt).toISOString() }] }) as never }, { warn: () => undefined },
    async (result) => { told = result; }, async ({ host, path }) => { asked.push(`${host}${path}`); if (status === 0) throw new Error('timeout'); return { status, text: '' }; }, () => time);
  await check.check();
  assert.equal(check.isAnswering(project.id), null);
  time += 5 * MINUTE;
  await check.check();
  assert.deepEqual(asked, ['shop.localhost/']);
  for (const [next, expected] of [[404, true], [502, true], [0, true], [500, false], [200, true]] as const) {
    status = next;
    await check.check();
    assert.equal(check.isAnswering(project.id), expected, String(next));
    assert.equal(told.get(project.id), expected);
  }
  startedAt = time;
  await check.check();
  assert.equal(check.isAnswering(project.id), null, 'after a restart');
});

test('a person is reminded when security fixes were not installed for a month', async () => {
  const now = Date.parse('2026-12-27T10:00:00Z');
  assert.equal(findOverdueFixes({ programsCheckedAt: '2026-12-01' }, now), null);
  assert.equal(findOverdueFixes({ programsCheckedAt: '2026-11-20' }, now), '2026-11-20');
  // An installation that never said so is not blamed.
  assert.equal(findOverdueFixes({}, now), null);
  assert.equal(findOverdueFixes(null, now), null);
});

test('only a tested version that is neither installed nor left counts as new', async () => {
  const [newest, installed] = ['a'.repeat(40), 'b'.repeat(40)];
  let runs: Array<{ name?: string; status: string; conclusion: string }> = [{ status: 'completed', conclusion: 'failure' }];
  const check = new UpdateCheckService({ warn: () => undefined }, async (path) => (path === '/commits/main' ? { sha: newest, commit: { message: 'Faster\n\nMore', committer: { date: '2026-12-27T08:00:00Z' } } } : { check_runs: runs }));
  await check.check();
  assert.equal(check.findNewer({ programVersion: installed }), null);
  runs = [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'skipped' }, { name: 'security images', status: 'completed', conclusion: 'failure' }];
  await check.check();
  assert.deepEqual(check.findNewer({ programVersion: installed }), { id: newest, title: 'Faster', date: '2026-12-27' });
  for (const host of [null, { programVersion: null }, { programVersion: newest }, { programVersion: installed, skippedVersion: newest }]) assert.equal(check.findNewer(host), null);
});
