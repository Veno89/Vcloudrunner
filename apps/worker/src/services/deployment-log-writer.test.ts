import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { createLineCleaner, secretValuesOf } = await import('@vcloudrunner/shared-types');
const { DeploymentLogWriter } = await import('./deployment-log-writer.js');

test('passwords and keys are hidden, while names and addresses stay readable', () => {
  const clean = createLineCleaner(secretValuesOf({
    DATABASE_URL: 'postgresql://app:pa55w0rd-x@db:5432/shop',
    JWT_SECRET: 'jwt-secret-value',
    APP_URL: 'http://shop.localhost',
    NEXT_PUBLIC_MAPS_KEY: 'public-maps-key',
    VCLOUDRUNNER_PROJECT_SLUG: 'shop-frontend',
    FEATURE_KEY: 'true'
  }));

  assert.equal(clean('connect postgresql://app:pa55w0rd-x@db:5432/shop'), 'connect ••••••');
  assert.equal(clean('password is pa55w0rd-x, token jwt-secret-value'), 'password is ••••••, token ••••••');
  assert.equal(clean('http://shop.localhost shop-frontend public-maps-key true'), 'http://shop.localhost shop-frontend public-maps-key true');
  assert.equal(clean('\u001b[32mgreen\u001b[0m'), 'green');
});

test('lines are stored in batches, in order', async () => {
  const batches: string[][] = [];
  const writer = new DeploymentLogWriter({ appendLogs: async (_id, lines) => { batches.push(lines.map((line) => line.message)); } }, 'dep', (line) => line);

  writer.write('one');
  writer.write('  ');
  writer.write('two');
  await writer.flush();

  assert.deepEqual(batches, [['one', 'two']]);
});

test('a database problem does not stop the deployment', async () => {
  const writer = new DeploymentLogWriter({ appendLogs: async () => { throw new Error('down'); } }, 'dep', (line) => line);
  writer.write('one');
  await writer.flush();
});
