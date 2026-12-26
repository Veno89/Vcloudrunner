import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { RuntimeControl } = await import('./runtime-control.js');
const { RuntimeReconciler } = await import('./runtime-reconciler.js');

/** One application, with the real control and the real regular check working on it. */
function createApplication(recorded: 'running' | 'stopped') {
  const row = { deployment_id: 'd1', project_id: 'p1', service_name: 'app', status: recorded as string, container_id: 'c1', internal_port: 3000, service_kind: 'web' };
  const container = { state: recorded === 'running' ? 'running' : 'exited' };
  const events: string[] = [];
  let whileStarting = async () => {};
  const runtime = {
    inspectContainer: async () => ({ id: 'c1', name: 'c1', running: container.state === 'running', restartCount: 0, startedAt: null, health: null }),
    listManagedContainers: async () => [{ id: 'c1', name: 'c1', deploymentId: 'd1', projectId: 'p1', serviceName: 'app', state: container.state }],
    startExistingContainer: async () => { container.state = 'running'; events.push('started'); },
    stopContainer: async () => { container.state = 'exited'; events.push('stopped'); }
  };
  const store = {
    findDeploymentContainer: async () => ({ ...row }),
    listDeploymentContainers: async () => [{ ...row }],
    listActiveDeploymentIds: async () => [],
    listBusyServices: async () => [],
    markStatusRunning: async () => { row.status = 'running'; },
    markStatusStopped: async () => { row.status = 'stopped'; },
    markFailed: async () => { events.push('failed'); }
  };
  const readiness = {
    waitUntilReady: async () => {
      await whileStarting();
      if (container.state !== 'running') throw new Error('stopped right after starting');
    }
  };
  const networks = { ensure: async () => 'n' };
  const ingress = { syncRoutes: async () => {} };
  const control = new RuntimeControl(store, runtime as never, networks as never, readiness, ingress as never, {} as never, {} as never);
  const reconciler = new RuntimeReconciler(store, runtime as never, networks as never, ingress as never, { info() {}, warn() {} }, new Set(), new Set(), control.starting);
  return { row, container, events, control, reconciler, store, duringStart: (run: () => Promise<unknown>) => { whileStarting = async () => { await run(); }; } };
}

test('the regular check does not stop an application that is just being started', async () => {
  const app = createApplication('stopped');
  app.duringStart(() => app.reconciler.reconcile());

  await app.control.start('d1');
  await app.reconciler.reconcile();

  assert.deepEqual([app.row.status, app.container.state, app.events], ['running', 'running', ['started']]);
});

test('a check that began before the start does not stop the application after it', async () => {
  const app = createApplication('stopped');
  const listed = app.store.listDeploymentContainers;
  // The check has read "stopped", and the application is started before it goes on.
  app.store.listDeploymentContainers = async () => { const rows = await listed(); await app.control.start('d1'); return rows; };

  await app.reconciler.reconcile();
  assert.deepEqual([app.row.status, app.container.state, app.events], ['running', 'running', ['started']]);
});

test('a check that began before the stop does not start the application again', async () => {
  const app = createApplication('running');
  const listed = app.store.listDeploymentContainers;
  app.store.listDeploymentContainers = async () => { const rows = await listed(); await app.control.stop('d1'); return rows; };

  await app.reconciler.reconcile();
  assert.deepEqual([app.row.status, app.container.state, app.events], ['stopped', 'exited', ['stopped']]);
});

test('an application that never answers is stopped again by the regular check', async () => {
  const app = createApplication('stopped');
  app.duringStart(async () => { throw new Error('no answer'); });

  await assert.rejects(app.control.start('d1'), /no answer/);
  await app.reconciler.reconcile();
  assert.deepEqual([app.row.status, app.events], ['stopped', ['started', 'stopped']]);
});
