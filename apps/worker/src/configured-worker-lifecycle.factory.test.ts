import assert from 'node:assert/strict';
import test from 'node:test';

await import('./test/worker-test-env.js');

const { createConfiguredWorkerLifecycle } = await import('./configured-worker-lifecycle.factory.js');

function createLogger() {
  return {
    info() {},
    warn() {},
    error() {}
  };
}

async function flushAsyncWork() {
  await Promise.resolve();
  await Promise.resolve();
}

test('createConfiguredWorkerLifecycle wires the state service, reconciliation and scheduler', async () => {
  const logger = createLogger();
  const calls = {
    schedulerStart: 0,
    heartbeatPublish: 0,
    reconciliations: 0
  };

  const lifecycle = createConfiguredWorkerLifecycle({
    logger,
    closeWorker: async () => undefined,
    createStateService: (() => ({ marker: 'state' })) as never,
    reconcile: async () => {
      calls.reconciliations += 1;
      return {};
    },
    createScheduler: ((options: {
      logger: typeof logger;
      stateService: { marker: string };
      reconcile: () => Promise<unknown>;
    }) => {
      assert.equal(options.logger, logger);
      assert.equal(options.stateService.marker, 'state');
      assert.equal(typeof options.reconcile, 'function');

      return {
        start() {
          calls.schedulerStart += 1;
        },
        async stop() {},
        async publishHeartbeat() {
          calls.heartbeatPublish += 1;
        }
      };
    }) as never
  });

  lifecycle.handleReady();
  await flushAsyncWork();

  assert.equal(calls.schedulerStart, 1);
  assert.equal(calls.heartbeatPublish, 1);
  assert.equal(calls.reconciliations, 1);
});
