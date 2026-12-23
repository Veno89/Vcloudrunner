import assert from 'node:assert/strict';
import test from 'node:test';

const { AutomationService, nextRequestAt } = await import('./automation.service.js');

const base = { intervalMinutes: null, frequency: null, weekday: 1, time: null, timeZone: 'Europe/Stockholm', enabled: true };
const now = Date.parse('2026-01-15T12:00:00Z');

test('the next time of a scheduled request follows its rule', () => {
  assert.equal(nextRequestAt({ ...base, intervalMinutes: 15 }, now)?.toISOString(), '2026-01-15T12:15:00.000Z');
  assert.equal(nextRequestAt({ ...base, frequency: 'daily', time: '08:30' }, now)?.toISOString(), '2026-01-16T07:30:00.000Z');
  assert.equal(nextRequestAt({ ...base, frequency: 'weekly', time: '08:30' }, now)?.toISOString(), '2026-01-19T07:30:00.000Z');
  assert.equal(nextRequestAt({ ...base, intervalMinutes: 15, enabled: false }, now), null);
});

function createHarness(rows: object[], options: { head?: string | Error; deployed?: boolean } = {}) {
  const calls: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  const db = {
    selectDistinctOn: () => ({ from: () => ({ orderBy: async () => rows }) }),
    select: () => ({ from: () => ({ where: async () => rows }) }),
    update: () => ({ set: (values: Record<string, unknown>) => ({ where: async () => { updates.push(values); } }) })
  };
  const service = new AutomationService(db as never, {
    deploymentsService: {
      rollbackToDeployment: async ({ deploymentId }: { deploymentId: string }) => { calls.push(`restore ${deploymentId}`); },
      deployAllServices: async ({ correlationId }: { correlationId: string }) => { calls.push(correlationId); return [{ serviceName: 'app', status: options.deployed === false ? 'skipped' : 'created' }]; }
    } as never,
    environmentService: { list: async () => [] } as never,
    runtime: { readGitHead: async () => { if (options.head instanceof Error) throw options.head; return options.head ?? null; } },
    githubTokens: { getInstallationForProject: async () => null },
    logger: { warn() {} }
  });
  return { service, calls, updates };
}

test('only applications whose container disappeared are brought back, and only from a stored version', async () => {
  const row = { projectId: 'p', status: 'failed', errorCode: 'CONTAINER_MISSING', imageTag: 'x' };
  const { service, calls } = createHarness([
    { ...row, id: 'gone' }, { ...row, id: 'never built', imageTag: null }, { ...row, id: 'broken', errorCode: 'DEPLOYMENT_NOT_READY' }, { ...row, id: 'fine', status: 'running', errorCode: null }
  ]);
  await service.restoreMissingApplications();
  assert.deepEqual(calls, ['restore gone']);
});

const project = { id: 'p', gitRepositoryUrl: 'https://x', defaultBranch: 'main', githubInstallationId: null, autoDeployCommit: 'a'.repeat(40) };

test('a new commit is deployed once, and again later when another deployment is in the way', async () => {
  const same = createHarness([project], { head: 'a'.repeat(40) });
  await same.service.deployNewCommits();
  assert.deepEqual(same.calls, []);

  const next = createHarness([project], { head: 'b'.repeat(40) });
  await next.service.deployNewCommits();
  assert.deepEqual(next.calls, ['auto-bbbbbbbbbbbb']);
  assert.equal(next.updates[0]!.autoDeployCommit, 'b'.repeat(40));

  const busy = createHarness([project], { head: 'b'.repeat(40), deployed: false });
  await busy.service.deployNewCommits();
  assert.equal('autoDeployCommit' in busy.updates[0]!, false);
});

test('an unreachable repository is reported without details that could contain secrets', async () => {
  const { service, updates } = createHarness([project], { head: new Error('fatal: https://token@host failed') });
  await service.deployNewCommits();
  assert.equal(updates[0]!.autoDeployError, 'The repository could not be checked.');
});
