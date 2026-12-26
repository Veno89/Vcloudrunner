import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');

const { env } = await import('../config/env.js');
const { createDatabasePool } = await import('./database-pool.js');

test('the pool uses the configured limits and survives a restart of the database', () => {
  class FakePool {
    readonly listeners = new Map<string, (error: Error) => void>();

    constructor(public readonly options: Record<string, unknown>) {}

    on(event: string, listener: (error: Error) => void) {
      this.listeners.set(event, listener);
    }
  }

  const pool = createDatabasePool(FakePool as never) as unknown as FakePool;

  // Without this listener, a restart of the database would end the worker.
  pool.listeners.get('error')!(new Error('terminating connection'));

  assert.deepEqual(pool.options, {
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_POOL_CONNECTION_TIMEOUT_MS,
    statement_timeout: env.DB_POOL_STATEMENT_TIMEOUT_MS
  });
});
