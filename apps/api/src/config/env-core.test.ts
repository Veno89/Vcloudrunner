import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEnv } from './env-core.js';

const REQUIRED_ENV = {
  DATABASE_URL: 'postgres://user:pass@localhost:5432/db',
  REDIS_URL: 'redis://:pass@localhost:6379/0',
  ENCRYPTION_KEY: '12345678901234567890123456789012'
};

test('parseEnv defaults TRUST_PROXY to false', () => {
  const env = parseEnv(REQUIRED_ENV);

  assert.equal(env.TRUST_PROXY, false);
});

test('parseEnv honors explicit false string values for boolean flags', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    TRUST_PROXY: 'false',
    CORS_ALLOW_CREDENTIALS: 'false',
    ALLOW_REGISTRATION: 'false'
  });

  assert.equal(env.TRUST_PROXY, false);
  assert.equal(env.CORS_ALLOW_CREDENTIALS, false);
  assert.equal(env.ALLOW_REGISTRATION, false);
});

test('parseEnv honors common truthy and falsy env boolean strings', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    TRUST_PROXY: '1',
    CORS_ALLOW_CREDENTIALS: 'yes',
    ALLOW_REGISTRATION: 'on',
    AUTO_MIGRATE: '0'
  });

  assert.equal(env.TRUST_PROXY, true);
  assert.equal(env.CORS_ALLOW_CREDENTIALS, true);
  assert.equal(env.ALLOW_REGISTRATION, true);
  assert.equal(env.AUTO_MIGRATE, false);
});

test('parseEnv rejects invalid boolean strings', () => {
  assert.throws(
    () => parseEnv({ ...REQUIRED_ENV, ALLOW_REGISTRATION: 'definitely' }),
    /expected boolean/
  );
});

test('parseEnv defaults blank numeric strings instead of coercing them to zero', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    PORT: '   ',
    API_RATE_LIMIT_MAX: '',
    DEPLOYMENT_DEFAULT_MEMORY_MB: ''
  });

  assert.equal(env.PORT, 4000);
  assert.equal(env.API_RATE_LIMIT_MAX, 120);
  assert.equal(env.DEPLOYMENT_DEFAULT_MEMORY_MB, 512);
});

test('parseEnv preserves explicit zero-valued numeric strings where zero is valid', () => {
  const env = parseEnv({
    ...REQUIRED_ENV,
    PORT: '0',
    DB_POOL_STATEMENT_TIMEOUT_MS: '0'
  });

  assert.equal(env.PORT, 0);
  assert.equal(env.DB_POOL_STATEMENT_TIMEOUT_MS, 0);
});

test('parseEnv rejects malformed numeric strings', () => {
  assert.throws(
    () =>
      parseEnv({
        ...REQUIRED_ENV,
        PORT: '4000ms'
      }),
    /expected number/
  );
});

test('only this computer is served, and registration is closed, unless somebody changes it', () => {
  const env = parseEnv(REQUIRED_ENV);

  assert.equal(env.PLATFORM_DOMAIN, 'localhost');
  assert.equal(env.ALLOW_REGISTRATION, false);
});
