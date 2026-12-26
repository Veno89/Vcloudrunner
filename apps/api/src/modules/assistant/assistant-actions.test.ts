import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { ACTION_TYPES, ActionNotPossibleError, changeService, prepareAction, type ActionContext, type KnownProject } from './assistant-actions.js';

const app = { name: 'app', kind: 'web' as const, exposure: 'public' as const, sourceRoot: '.', build: { kind: 'node' as const, buildCommand: 'npm run build' }, runtime: { containerPort: 3000, memoryMb: 512 } };
const version = { id: 'aaaa1111-0000-4000-8000-000000000000', serviceName: 'app', status: 'superseded', createdAt: new Date('2026-01-01T10:00:00Z'), hasImage: true };
const nightly = { id: 's1', name: 'Nightly', path: '/api/cron', method: 'GET' as const, secretSetting: 'CRON_SECRET', intervalMinutes: null, frequency: 'daily' as const, weekday: 1, time: '03:00', timeZone: 'Europe/Oslo', enabled: true };
const shop: KnownProject = {
  id: 'p1', name: 'My Shop', slug: 'shop', sourceType: 'folder', sourceFolderKnown: true, visibility: 'local', services: [app], settingNames: ['API_KEY'],
  databases: [{ id: 'd1', name: 'main' }], domains: [{ id: 'h1', host: 'shop.example.com' }], schedules: [nightly], versions: [version]
};
const context: ActionContext = {
  projects: [shop, { ...shop, id: 'p2', name: 'Blog', slug: 'blog', sourceType: 'git', databases: [], schedules: [] }],
  backups: [{ id: 'bbbb2222-0000-4000-8000-000000000000', madeAt: new Date('2026-01-02T03:00:00Z'), projects: [{ projectId: 'p1', name: 'My Shop' }] }],
  backupPlan: { automatic: false, frequency: 'weekly', weekday: 2, time: '04:00', timeZone: 'UTC', keep: 7, projectIds: ['p2'] },
  timeZone: 'Europe/Oslo'
};

/** Confirms a suggestion and returns the requests it makes. */
async function confirm(suggestion: object, answers: Record<string, unknown> = {}, entered = '') {
  const requests: unknown[][] = [];
  const action = prepareAction(suggestion, context);
  const result = await action.run(async (method, path, ...body) => {
    requests.push([method, path, ...body]);
    return (answers[`${method} ${path}`] ?? {}) as never;
  }, entered);
  return { action, result, requests };
}

test('Claude is offered exactly the actions that exist here', async () => {
  const schema = JSON.parse(await readFile(new URL('../../../../../windows/agent/assistant-answer.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual([...schema.properties.actions.items.properties.type.enum].sort(), [...ACTION_TYPES].sort());
  const instructions = await readFile(new URL('../../../../../windows/agent/assistant-instructions.txt', import.meta.url), 'utf8');
  for (const type of ACTION_TYPES) assert.ok(instructions.includes(type), `${type} is not explained`);
});

test('every action leads to the request its button in the dashboard would make', async () => {
  const cases: Array<[object, unknown[]]> = [
    [{ type: 'deploy', project: 'shop' }, ['POST', '/folder-imports', { projectId: 'p1', noCache: false }]],
    [{ type: 'deploy', project: 'Blog', clean: true }, ['POST', '/projects/p2/deployments/all', { noCache: true }]],
    [{ type: 'restart', project: 'shop', service: null }, ['POST', '/projects/p1/control', { action: 'restart' }]],
    [{ type: 'stop', project: 'shop', service: 'app' }, ['POST', '/projects/p1/control', { action: 'stop', serviceName: 'app' }]],
    [{ type: 'roll-back', project: 'shop', version: 'aaaa1111' }, ['POST', `/projects/p1/deployments/${version.id}/rollback`]],
    [{ type: 'save-setting', project: 'shop', name: 'MODE', value: 'fast', valueFrom: 'text' }, ['PUT', '/projects/p1/environment-variables', { key: 'MODE', value: 'fast' }]],
    [{ type: 'remove-setting', project: 'shop', name: 'API_KEY' }, ['DELETE', '/projects/p1/environment-variables/API_KEY']],
    [{ type: 'rename-project', project: 'shop', name: 'Store' }, ['PATCH', '/projects/p1', { name: 'Store' }]],
    [{ type: 'set-visibility', project: 'shop', visibility: 'network' }, ['PUT', '/projects/p1/visibility', { visibility: 'network' }]],
    [{ type: 'add-domain', project: 'shop', host: 'a.example.com' }, ['POST', '/projects/p1/domains', { host: 'a.example.com' }]],
    [{ type: 'remove-domain', project: 'shop', host: 'shop.example.com' }, ['DELETE', '/projects/p1/domains/h1']],
    [{ type: 'set-local-https', project: 'shop', enabled: true }, ['PUT', '/projects/p1/local-https', { enabled: true }]],
    [{ type: 'set-auto-deploy', project: 'blog', enabled: true }, ['PUT', '/projects/p2/auto-deploy', { enabled: true }]],
    [{ type: 'create-database', project: 'shop', name: 'extra' }, ['POST', '/projects/p1/databases', { name: 'extra', serviceNames: ['app'] }]],
    [{ type: 'link-database', project: 'shop', name: 'main', services: [] }, ['PUT', '/projects/p1/databases/d1/service-links', { serviceNames: [] }]],
    [{ type: 'change-database-password', project: 'shop', name: 'main' }, ['POST', '/projects/p1/databases/d1/rotate-credentials']],
    [{ type: 'delete-database', project: 'shop', name: 'main' }, ['DELETE', '/projects/p1/databases/d1']],
    [{ type: 'add-redis', project: 'shop' }, ['POST', '/projects/p1/redis', {}]],
    [{ type: 'run-schedule', project: 'shop', name: 'nightly' }, ['POST', '/projects/p1/schedules/s1/run']],
    [{ type: 'remove-schedule', project: 'shop', name: 'nightly' }, ['DELETE', '/projects/p1/schedules/s1']],
    [{ type: 'delete-project', project: 'shop' }, ['DELETE', '/projects/p1?deleteData=false']],
    [{ type: 'create-backup' }, ['POST', '/backups', { projectIds: null }]],
    [{ type: 'create-backup', projects: ['shop'] }, ['POST', '/backups', { projectIds: ['p1'] }]],
    [{ type: 'restore-backup', backup: 'bbbb2222', project: 'shop', name: 'Copy' }, ['POST', `/backups/${context.backups[0]!.id}/restore`, { projectId: 'p1', name: 'Copy' }]],
    [{ type: 'clean-up-storage' }, ['POST', '/platform/storage/cleanup']],
    [{ type: 'set-notifications', enabled: false }, ['PUT', '/platform/notifications', { enabled: false }]]
  ];
  for (const [suggestion, expected] of cases) {
    const { requests, result } = await confirm(suggestion);
    assert.deepEqual(requests, [expected], JSON.stringify(suggestion));
    assert.ok(result.length > 0);
  }
});

test('cancelling reaches only deployments that are still running', async () => {
  const { requests } = await confirm({ type: 'cancel-deployment', project: 'shop' }, { 'GET /projects/p1/deployments': [{ id: 'x', status: 'building' }, { id: 'y', status: 'running' }] });
  assert.deepEqual(requests.slice(1), [['POST', '/projects/p1/deployments/x/cancel']]);
});

test('a secret is typed by the person or made here, and never comes from Claude', async () => {
  const typed = await confirm({ type: 'save-setting', project: 'shop', name: 'API_KEY', valueFrom: 'person', value: 'from Claude' }, {}, 'from the person');
  assert.deepEqual(typed.action.input, { label: 'Value for API_KEY' });
  assert.deepEqual(typed.requests[0]![2], { key: 'API_KEY', value: 'from the person' });

  const made = await confirm({ type: 'save-setting', project: 'shop', name: 'JWT_SECRET', valueFrom: 'random' });
  assert.match((made.requests[0]![2] as { value: string }).value, /^[0-9a-f]{64}$/);
  assert.throws(() => prepareAction({ type: 'save-setting', project: 'shop', name: 'URL', valueFrom: 'text', value: 'postgres://••••••@db' }, context), /hidden/);
});

test('the configuration changes only as the card says', async () => {
  const suggestion = { type: 'configure', project: 'shop', changes: { memoryMb: 1024, startCommand: 'node server.js', reset: ['buildCommand'], keepFolder: '/app/uploads' } };
  const { action, requests } = await confirm(suggestion, { 'GET /projects/p1': { services: [app] } });
  assert.deepEqual(action.details, ['Build command: npm run build → automatic', 'Start command: automatic → node server.js', 'Memory limit in MB: 512 → 1024', 'Folder to keep: /app/uploads', 'It applies from the next update on.']);
  assert.deepEqual(requests.at(-1), ['PATCH', '/projects/p1', { services: [{ ...app, build: { kind: 'node', startCommand: 'node server.js' }, runtime: { containerPort: 3000, memoryMb: 1024 }, volumes: [{ name: 'uploads', mountPath: '/app/uploads' }] }] }]);

  // Somebody chose another limit after the card was made.
  await assert.rejects(confirm(suggestion, { 'GET /projects/p1': { services: [{ ...app, runtime: { containerPort: 3000, memoryMb: 2048 } }] } }), /changed in the meantime/);
  assert.throws(() => prepareAction({ type: 'configure', project: 'shop', changes: { memoryMb: 1 } }, context), ActionNotPossibleError);
  assert.throws(() => prepareAction({ type: 'configure', project: 'shop', changes: { memoryMb: 512 } }, context), /already/);
  assert.throws(() => changeService({ name: 'redis', kind: 'worker', exposure: 'internal', sourceRoot: '.', image: 'redis:7' }, { startCommand: 'x' }), /finished image/);
});

test('a second folder to keep gets a name of its own', () => {
  const { service } = changeService({ ...app, volumes: [{ name: 'data', mountPath: '/app/data' }] }, { keepFolder: '/app/other/data' });
  assert.deepEqual(service.volumes, [{ name: 'data', mountPath: '/app/data' }, { name: 'data-2', mountPath: '/app/other/data' }]);
});

test('a scheduled task keeps what is not mentioned', async () => {
  const changed = await confirm({ type: 'save-schedule', project: 'shop', name: 'nightly', schedule: { everyMinutes: 30 } });
  const kept = Object.fromEntries(Object.entries(nightly).filter(([key]) => key !== 'id'));
  assert.deepEqual(changed.requests, [['PUT', '/projects/p1/schedules/s1', { ...kept, intervalMinutes: 30, frequency: null, time: null }]]);
  const created = await confirm({ type: 'save-schedule', project: 'blog', name: 'Weekly', schedule: { path: '/w', time: '08:00', weekday: 0 } });
  assert.deepEqual(created.requests, [['POST', '/projects/p2/schedules', { name: 'Weekly', path: '/w', method: 'GET', secretSetting: null, intervalMinutes: null, frequency: 'weekly', weekday: 0, time: '08:00', timeZone: 'Europe/Oslo', enabled: true }]]);
  await assert.rejects(confirm({ type: 'run-schedule', project: 'shop', name: 'nightly' }, { 'POST /projects/p1/schedules/s1/run': { lastStatus: 500, lastError: 'It answered with error 500' } }), /error 500/);
});

test('the backup plan keeps what is not mentioned', async () => {
  const off = { automatic: false, frequency: 'weekly', weekday: 2, time: '04:00', timeZone: 'UTC', keep: 7, projectIds: ['p2'] };
  const plan = async (suggestion: object) => (await confirm({ type: 'set-backup-plan', ...suggestion })).requests[0];
  assert.deepEqual(await plan({ enabled: true }), ['PUT', '/backups/settings', { ...off, automatic: true }]);
  assert.deepEqual(await plan({ enabled: true, time: '03:00', projects: [] }), ['PUT', '/backups/settings', { ...off, automatic: true, frequency: 'daily', time: '03:00', timeZone: 'Europe/Oslo', projectIds: null }]);
  assert.match(prepareAction({ type: 'set-backup-plan', enabled: true, keep: 3 }, context).warning ?? '', /deleted/);
});

test('new projects and services are checked like those from the form', async () => {
  const created = await confirm({ type: 'create-project', name: 'Demo', repository: 'https://github.com/a/b', changes: { kind: 'static', outputDirectory: 'dist' } });
  assert.deepEqual(created.requests[0]!.slice(0, 2), ['POST', '/launch']);
  assert.match(created.action.warning ?? '', /trust/);
  const added = await confirm({ type: 'add-service', project: 'shop', service: 'jobs', changes: { kind: 'node', role: 'worker' } }, { 'GET /projects/p1': { services: [app] } });
  assert.equal((added.requests[1]![2] as { services: object[] }).services.length, 2);
  for (const suggestion of [
    { type: 'create-project', name: 'Demo', changes: {} }, { type: 'create-project', name: 'Demo', repository: 'https://a.b/c', changes: {} },
    { type: 'add-service', project: 'shop', service: 'app', changes: { kind: 'node' } }, { type: 'add-service', project: 'shop', service: 'web', changes: { kind: 'node', role: 'public' } }
  ]) assert.throws(() => prepareAction(suggestion, context), ActionNotPossibleError, JSON.stringify(suggestion));
});

test('what deletes data asks for the name, and what opens an application to others warns', () => {
  const prepare = (suggestion: object) => prepareAction(suggestion, context);
  assert.equal(prepare({ type: 'delete-project', project: 'shop' }).confirmation, 'My Shop');
  assert.equal(prepare({ type: 'delete-database', project: 'shop', name: 'main' }).confirmation, 'main');
  assert.equal(prepare({ type: 'remove-setting', project: 'shop', name: 'API_KEY' }).confirmation, 'API_KEY');
  assert.equal(prepare({ type: 'deploy', project: 'shop' }).confirmation, null);
  assert.match(prepare({ type: 'set-visibility', project: 'shop', visibility: 'public' }).warning ?? '', /internet/);
  assert.equal(prepare({ type: 'set-visibility', project: 'shop', visibility: 'local' }).warning, null);
});

test('suggestions that do not fit what exists are refused', () => {
  for (const suggestion of [
    null, 'deploy', {}, { type: 'format-disk' }, { type: 'deploy' }, { type: 'deploy', project: 'unknown' }, { type: 'stop', project: 'shop', service: 'x' },
    { type: 'roll-back', project: 'shop', version: 'cccc3333' }, { type: 'save-setting', project: 'shop', name: 'BAD NAME', valueFrom: 'random' },
    { type: 'save-setting', project: 'shop', name: 'X', valueFrom: 'text' }, { type: 'remove-setting', project: 'shop', name: 'NOPE' },
    { type: 'delete-database', project: 'blog', name: 'main' }, { type: 'set-auto-deploy', project: 'shop', enabled: true },
    { type: 'restore-backup', backup: 'bbbb2222', project: 'blog', name: 'x' }, { type: 'save-schedule', project: 'blog', name: 'x', schedule: { path: '/x' } }
  ]) assert.throws(() => prepareAction(suggestion, context), ActionNotPossibleError, JSON.stringify(suggestion));
});

test('an update that cannot use the folder is reported as failed, not as started', async () => {
  const copy = (status: string, message?: string) => ({ id: 'i1', status, error: message ? { message } : null });
  const deploy = { type: 'deploy', project: 'shop' };
  await assert.rejects(confirm(deploy, { 'POST /folder-imports': copy('pending'), 'GET /folder-imports/i1': copy('failed', 'GitHub cannot be reached.') }), /GitHub cannot be reached/);
  const { requests, result } = await confirm(deploy, { 'POST /folder-imports': copy('fetching'), 'GET /folder-imports/i1': copy('ready') });
  assert.equal(requests.length, 2);
  assert.match(result, /has started/);
  assert.match((await confirm(deploy, { 'POST /folder-imports': copy('pending'), 'GET /folder-imports/i1': copy('unchanged') })).result, /already up to date/);
});
