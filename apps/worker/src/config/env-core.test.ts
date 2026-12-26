import assert from 'node:assert/strict';
import test from 'node:test';

import { parseEnv } from './env-core.js';

const REQUIRED_ENV = {
  ENCRYPTION_KEY: '12345678901234567890123456789012',
  REDIS_URL: 'redis://localhost:6379',
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/vcloudrunner'
};

test('parseEnv defaults blank worker numeric strings instead of coercing them to zero', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    DEPLOYMENT_CONCURRENCY: '',
    DEPLOYMENT_READY_TIMEOUT_MS: ' ',
    DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT: ''
  });

  assert.equal(env.DEPLOYMENT_CONCURRENCY, 1);
  assert.equal(env.DEPLOYMENT_READY_TIMEOUT_MS, 120000);
  assert.equal(env.DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT, 2000);
});

test('parseEnv preserves explicit zero-valued worker numeric strings where zero is valid', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    DB_POOL_STATEMENT_TIMEOUT_MS: '0'
  });

  assert.equal(env.DB_POOL_STATEMENT_TIMEOUT_MS, 0);
});

test('parseEnv rejects malformed worker numeric strings', () => {
  assert.throws(
    () =>
      parseEnv({
        ...REQUIRED_ENV,
        DEPLOYMENT_EXECUTION_TIMEOUT_MS: '10m'
      }),
    /expected number/
  );
});

