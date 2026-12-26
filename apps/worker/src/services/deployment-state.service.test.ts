import test from 'node:test';
import assert from 'node:assert/strict';

await import('../test/worker-test-env.js');

const { env } = await import('../config/env.js');
const { logger } = await import('../logger/logger.js');
const { DeploymentStateRepository } = await import('./deployment-state.repository.js');
const { DeploymentStateService } = await import('./deployment-state.service.js');

interface RecordedQuery {
  text: string;
  params: unknown[] | undefined;
}

class MockPool {
  readonly queries: RecordedQuery[] = [];

  constructor(
    private readonly onQuery?: (text: string, params: unknown[] | undefined) => void | Promise<void>
  ) {}

  async query(text: string, params?: unknown[]) {
    this.queries.push({ text, params });
    await this.onQuery?.(text, params);
    return { rowCount: 1, rows: [] };
  }
}

function createService({ pool }: { pool: MockPool }) {
  return new DeploymentStateService(new DeploymentStateRepository(pool));
}

test('appendLog writes truncated message and enforces per-deployment retention', async () => {
  const pool = new MockPool();
  const service = createService({ pool });
  const longMessage = 'x'.repeat(12000);

  await service.appendLog('dep-123', longMessage, 'warn');

  assert.equal(pool.queries.length, 2);
  assert.match(pool.queries[0].text, /insert into deployment_logs/i);
  assert.deepEqual(pool.queries[0].params, ['dep-123', 'warn', 'x'.repeat(10000)]);

  assert.match(pool.queries[1].text, /delete from deployment_logs/i);
  assert.deepEqual(pool.queries[1].params, ['dep-123', env.DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT]);
});

test('markFailed writes failed status, error log, and applies retention cap', async () => {
  const pool = new MockPool();
  const service = createService({ pool });

  await service.markFailed('dep-456', 'fatal failure');

  assert.equal(pool.queries.length, 3);
  assert.match(pool.queries[0].text, /update deployments/i);
  assert.deepEqual(pool.queries[0].params, ['dep-456', 'DEPLOYMENT_FAILED', 'fatal failure']);

  assert.match(pool.queries[1].text, /insert into deployment_logs/i);
  assert.deepEqual(pool.queries[1].params, ['dep-456', 'error', 'fatal failure']);

  assert.match(pool.queries[2].text, /delete from deployment_logs/i);
  assert.deepEqual(pool.queries[2].params, ['dep-456', env.DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT]);
});

test('markFailed still succeeds when the failure log insert fails after the status update', async () => {
  const warnings: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
  const originalWarn = logger.warn;
  const pool = new MockPool(async (text) => {
    if (/insert into deployment_logs/i.test(text)) {
      throw new Error('log insert failed');
    }
  });
  const service = createService({ pool });

  logger.warn = (message, metadata) => {
    warnings.push({ message, metadata });
  };

  try {
    await service.markFailed('dep-log-fail-failed', 'fatal failure');
  } finally {
    logger.warn = originalWarn;
  }

  assert.equal(pool.queries.length, 3);
  assert.match(pool.queries[0].text, /update deployments/i);
  assert.match(pool.queries[1].text, /insert into deployment_logs/i);
  assert.match(pool.queries[2].text, /delete from deployment_logs/i);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, 'deployment failed log insert failed after status update');
  assert.equal(warnings[0]?.metadata?.deploymentId, 'dep-log-fail-failed');
});

test('appendLog still succeeds when retention enforcement fails after the log write', async () => {
  const warnings: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
  const originalWarn = logger.warn;
  const pool = new MockPool(async (text) => {
    if (/delete from deployment_logs/i.test(text)) {
      throw new Error('retention delete failed');
    }
  });
  const service = createService({ pool });

  logger.warn = (message, metadata) => {
    warnings.push({ message, metadata });
  };

  try {
    await service.appendLog('dep-retention-log', 'hello world', 'info');
  } finally {
    logger.warn = originalWarn;
  }

  assert.equal(pool.queries.length, 2);
  assert.match(pool.queries[0].text, /insert into deployment_logs/i);
  assert.match(pool.queries[1].text, /delete from deployment_logs/i);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, 'deployment log retention enforcement failed after write');
  assert.equal(warnings[0]?.metadata?.deploymentId, 'dep-retention-log');
});

test('markStopped still succeeds when retention enforcement fails after the stop write', async () => {
  const warnings: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
  const originalWarn = logger.warn;
  const pool = new MockPool(async (text) => {
    if (/delete from deployment_logs/i.test(text)) {
      throw new Error('retention delete failed');
    }
  });
  const service = createService({ pool });

  logger.warn = (message, metadata) => {
    warnings.push({ message, metadata });
  };

  try {
    await service.markStopped('dep-retention-stop', 'cancelled');
  } finally {
    logger.warn = originalWarn;
  }

  assert.equal(pool.queries.length, 3);
  assert.match(pool.queries[0].text, /update deployments/i);
  assert.match(pool.queries[1].text, /insert into deployment_logs/i);
  assert.match(pool.queries[2].text, /delete from deployment_logs/i);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, 'deployment log retention enforcement failed after write');
  assert.equal(warnings[0]?.metadata?.deploymentId, 'dep-retention-stop');
});

test('markStopped still succeeds when the stop log insert fails after the status update', async () => {
  const warnings: Array<{ message: string; metadata?: Record<string, unknown> }> = [];
  const originalWarn = logger.warn;
  const pool = new MockPool(async (text) => {
    if (/insert into deployment_logs/i.test(text)) {
      throw new Error('log insert failed');
    }
  });
  const service = createService({ pool });

  logger.warn = (message, metadata) => {
    warnings.push({ message, metadata });
  };

  try {
    await service.markStopped('dep-log-fail-stopped', 'cancelled');
  } finally {
    logger.warn = originalWarn;
  }

  assert.equal(pool.queries.length, 3);
  assert.match(pool.queries[0].text, /update deployments/i);
  assert.match(pool.queries[1].text, /insert into deployment_logs/i);
  assert.match(pool.queries[2].text, /delete from deployment_logs/i);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.message, 'deployment stopped log insert failed after status update');
  assert.equal(warnings[0]?.metadata?.deploymentId, 'dep-log-fail-stopped');
});

test('pruneLogsByRetentionWindow deletes old log rows using configured day window', async () => {
  const pool = new MockPool();
  const service = createService({ pool });

  await service.pruneLogsByRetentionWindow();

  assert.equal(pool.queries.length, 1);
  assert.match(pool.queries[0].text, /where timestamp < now\(\) - \(\$1::int \* interval '1 day'\)/i);
  assert.deepEqual(pool.queries[0].params, [env.DEPLOYMENT_LOG_RETENTION_DAYS]);
});


test('recoverStuckDeployments continues after one deployment recovery fails', async () => {
  const service = createService({ pool: new MockPool() }) as unknown as {
    repository: { listStuckDeployments: () => Promise<Array<{ id: string; status: 'queued' | 'building' }>> };
    markFailed: (deploymentId: string, message: string) => Promise<void>;
    recoverStuckDeployments: () => Promise<number>;
  };
  const attemptedIds: string[] = [];

  service.repository = {
    listStuckDeployments: async () => [
      { id: 'dep-fail', status: 'queued' },
      { id: 'dep-ok', status: 'building' }
    ]
  };
  service.markFailed = async (deploymentId) => {
    attemptedIds.push(deploymentId);
    if (deploymentId === 'dep-fail') {
      throw new Error('database write failed');
    }
  };

  const recoveredCount = await service.recoverStuckDeployments();

  assert.equal(recoveredCount, 1);
  assert.deepEqual(attemptedIds, ['dep-fail', 'dep-ok']);
});

test('a deployment that still waits for its turn is not given up', async () => {
  const failed: string[] = [];
  const service = new DeploymentStateService({
    listStuckDeployments: async () => [{ id: 'waiting', status: 'queued' }, { id: 'lost', status: 'queued' }],
    markStatusFailed: async (id: string) => { failed.push(id); },
    insertLog: async () => {},
    enforceRetentionForDeployment: async () => {}
  } as never, async (id) => id === 'waiting');

  assert.equal(await service.recoverStuckDeployments(), 1);
  assert.deepEqual(failed, ['lost']);
});
