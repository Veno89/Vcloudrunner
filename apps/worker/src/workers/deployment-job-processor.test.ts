import assert from 'node:assert/strict';
import test from 'node:test';

import type { DeploymentJobPayload } from '@vcloudrunner/shared-types';
import { sealJson } from '@vcloudrunner/shared-types/sealed';

import type { RuntimeExecutor } from '../services/runtime/runtime-executor.js';

await import('../test/worker-test-env.js');
const { createDeploymentJobProcessor } = await import('./deployment-job-processor.js');
const { DeploymentFailure } = await import('./deployment-errors.js');

const job: DeploymentJobPayload = {
  deploymentId: 'dep-1', projectId: 'p1', projectSlug: 'shop', correlationId: 'corr',
  source: { type: 'folder', snapshotId: 's1' },
  publicRouteHosts: ['shop.localhost', 'shop.example.com'],
  sealedSecrets: sealJson(process.env.ENCRYPTION_KEY!, { env: { API_KEY: 'super-secret-value' } }),
  runtime: { containerPort: 3000, memoryMb: 512, cpuMillicores: 500 }
};
const live = { containerId: 'c-new', containerName: 'n', imageTag: 'img', internalPort: 3000 };

function createHarness(options: {
  run?: RuntimeExecutor['run'];
  cancelled?: () => boolean;
  status?: string | null;
  syncRoutes?: (activating: boolean) => Promise<void>;
  markRunning?: () => Promise<void>;
} = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  let runningInput: Record<string, unknown> | null = null;
  const process = createDeploymentJobProcessor({
    runtimeExecutor: {
      run: async (...args) => { calls.push('run'); return options.run ? options.run(...args) : live; },
      discard: async () => { calls.push('discard'); },
      retirePrevious: async () => { calls.push('retire'); }
    },
    stateService: {
      getStatus: async () => (options.status === undefined ? 'queued' : options.status),
      isCancellationRequested: async () => options.cancelled?.() ?? false,
      markBuilding: async () => { calls.push('building'); },
      markStage: async (_id, stage) => { calls.push(`stage ${stage}`); },
      markRunning: async (input) => { calls.push('running'); runningInput = input; await options.markRunning?.(); },
      markStopped: async () => { calls.push('stopped'); },
      markFailed: async (_id, message, code) => { calls.push(`failed ${code}`); logs.push(message); },
      appendLogs: async (_id, lines) => { logs.push(...lines.map((line) => line.message)); }
    },
    ingressManager: { syncRoutes: async (activating) => { calls.push(activating ? `switch ${activating.containerId}` : 'routes'); await options.syncRoutes?.(Boolean(activating)); } },
    logger: { info() {}, warn() {}, error() {} },
    cancellationPollMs: 5
  });
  return {
    calls, logs, runningInput: () => runningInput,
    process: (attemptsMade = 0) => process({ data: job, attemptsMade, opts: { attempts: 3 } })
  };
}

test('traffic moves only after the new version answered, and the old one stops last', async () => {
  const harness = createHarness();
  await harness.process();

  assert.deepEqual(harness.calls, ['building', 'run', 'switch c-new', 'running', 'routes', 'retire']);
  assert.deepEqual(harness.runningInput()?.routeHosts, ['shop.localhost', 'shop.example.com']);
  assert.equal(harness.runningInput()?.runtimeUrl, 'http://shop.localhost');
});

test('work that is handed out again after it was done leaves the running application alone', async () => {
  const harness = createHarness({ status: 'running' });
  await harness.process(1);
  // Only what may have been missed: the addresses, and the version before.
  assert.deepEqual(harness.calls, ['routes', 'retire']);
});

test('a deployment that was given up, replaced or deleted does not start later', async () => {
  for (const status of ['failed', 'superseded', null]) {
    const harness = createHarness({ status });
    await harness.process();
    assert.deepEqual(harness.calls, [], String(status));
  }
});

test('secrets are removed from build output and from error messages', async () => {
  const harness = createHarness({
    run: async (_job, secrets, hooks) => {
      hooks.onLog(`using ${secrets.env.API_KEY}`);
      throw new DeploymentFailure('DEPLOYMENT_BUILD_FAILED', `bad key ${secrets.env.API_KEY}`, false);
    }
  });

  await assert.rejects(harness.process(), (error: Error) => !error.message.includes('super-secret-value'));
  assert.doesNotMatch(harness.logs.join('\n'), /super-secret-value/);
  assert.match(harness.logs.join('\n'), /using ••••••/);
});

test('a failed deployment never touches the current version', async () => {
  const harness = createHarness({ run: async () => { throw new DeploymentFailure('DEPLOYMENT_NOT_READY', 'no answer', false); } });

  await assert.rejects(harness.process());
  assert.deepEqual(harness.calls, ['building', 'run', 'failed DEPLOYMENT_NOT_READY']);
});

test('temporary problems are retried, and only the last attempt fails the deployment', async () => {
  const harness = createHarness({ run: async () => { throw new Error('connection reset'); } });

  await assert.rejects(harness.process(0));
  assert.ok(!harness.calls.some((call) => call.startsWith('failed')));
  await assert.rejects(harness.process(2));
  assert.equal(harness.calls.at(-1), 'failed DEPLOYMENT_TRANSIENT_FAILURE');
});

test('cancelling stops the running build', async () => {
  let cancelled = false;
  const harness = createHarness({
    cancelled: () => cancelled,
    run: (_job, _secrets, hooks) => new Promise((_resolve, reject) => {
      hooks.signal.addEventListener('abort', () => reject(hooks.signal.reason));
      cancelled = true;
    })
  });

  await harness.process();
  assert.deepEqual(harness.calls, ['building', 'run', 'stopped']);
});

test('a version that cannot be recorded is removed again', async () => {
  const harness = createHarness({ markRunning: async () => { throw new Error('database unavailable'); } });

  await assert.rejects(harness.process(2));
  assert.deepEqual(harness.calls.slice(2, 6), ['switch c-new', 'running', 'routes', 'discard']);
  assert.ok(!harness.calls.includes('retire'));
});

test('a proxy problem after activation does not fail or remove the new version', async () => {
  const harness = createHarness({ syncRoutes: async (activating) => { if (!activating) throw new Error('caddy down'); } });

  await harness.process();
  assert.ok(!harness.calls.includes('discard'));
  assert.ok(!harness.calls.some((call) => call.startsWith('failed')));
});
