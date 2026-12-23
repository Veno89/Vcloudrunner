import assert from 'node:assert/strict';
import test from 'node:test';

import { RuntimeReconciler } from './runtime-reconciler.js';

interface Setup {
  rows?: Array<{ id: string; status: 'running' | 'stopped'; service?: string }>;
  containers?: Array<{ id: string; state: string; service?: string }>;
  busy?: string[];
  active?: string[];
}

async function reconcile(setup: Setup) {
  const calls: string[] = [];
  const reconciler = new RuntimeReconciler(
    {
      listDeploymentContainers: async () => (setup.rows ?? []).map((row) => ({
        deployment_id: row.id, project_id: 'p1', service_name: row.service ?? 'app', status: row.status,
        container_id: `c-${row.id}`, internal_port: 3000, service_kind: 'web'
      })),
      listActiveDeploymentIds: async () => setup.active ?? [],
      listBusyServices: async () => (setup.busy ?? []).map((serviceName) => ({ projectId: 'p1', serviceName })),
      markFailed: async (id: string) => { calls.push(`failed ${id}`); }
    },
    {
      listManagedContainers: async () => (setup.containers ?? []).map((item) => ({
        id: `c-${item.id}`, name: item.id, state: item.state, projectId: 'p1', serviceName: item.service ?? 'app', deploymentId: item.id
      })),
      startExistingContainer: async (id: string) => { calls.push(`start ${id}`); },
      stopContainer: async (id: string) => { calls.push(`stop ${id}`); },
      removeContainer: async (id: string) => { calls.push(`remove ${id}`); }
    } as never,
    { ensure: async (id: string) => { calls.push(`network ${id}`); return 'n'; } } as never,
    { syncRoutes: async () => { calls.push('routes'); } },
    { info() {}, warn() {} }
  );

  await reconciler.reconcile();
  return calls;
}

test('starts applications that should run and leaves stopped ones alone', async () => {
  const calls = await reconcile({
    rows: [{ id: 'a', status: 'running' }, { id: 'b', status: 'stopped', service: 'jobs' }],
    containers: [{ id: 'a', state: 'exited' }, { id: 'b', state: 'exited', service: 'jobs' }]
  });
  assert.deepEqual(calls, ['start c-a', 'network p1', 'routes']);
});

test('stops an application that a person stopped but Docker started again', async () => {
  assert.deepEqual(await reconcile({ rows: [{ id: 'a', status: 'stopped' }], containers: [{ id: 'a', state: 'running' }] }), ['stop c-a', 'routes']);
});

test('removes containers of replaced versions, but not of deployments in progress', async () => {
  const calls = await reconcile({
    rows: [{ id: 'new', status: 'running' }],
    containers: [{ id: 'new', state: 'running' }, { id: 'old', state: 'running' }, { id: 'building', state: 'running', service: 'jobs' }],
    active: ['building']
  });
  assert.deepEqual(calls, ['stop c-old', 'remove c-old', 'network p1', 'routes']);
});

test('does not interfere with a service that is being deployed', async () => {
  const calls = await reconcile({ rows: [{ id: 'a', status: 'running' }], containers: [{ id: 'a', state: 'exited' }], busy: ['app'] });
  assert.deepEqual(calls, ['network p1', 'routes']);
});

test('reports an application whose container was deleted by hand', async () => {
  assert.deepEqual(await reconcile({ rows: [{ id: 'a', status: 'running' }] }), ['failed a', 'network p1', 'routes']);
});
