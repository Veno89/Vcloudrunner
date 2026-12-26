import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { createTokenDatabase } = await import('../test/sign-in.js');
const { authContextPlugin, requireAuthContext } = await import('./auth-context.js');
const { errorHandlerPlugin } = await import('./error-handler.js');

const userId = '00000000-0000-0000-0000-000000000010';

async function createApp(t: TestContext) {
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, {
    dbClient: createTokenDatabase([
      { token: 'limited-token', userId, scopes: ['projects:read'] },
      { token: 'admin-token', userId, role: 'admin' }
    ])
  });
  app.get('/v1/me', async (request) => requireAuthContext(request));
  app.get('/other', async (request) => requireAuthContext(request));
  await app.ready();
  return app;
}

test('a stored token signs in with its own role and rights', async (t) => {
  const app = await createApp(t);

  const limited = await app.inject({ url: '/v1/me', headers: { authorization: 'Bearer limited-token' } });
  assert.deepEqual(limited.json(), { userId, role: 'user', scopes: ['projects:read'] });

  const admin = await app.inject({ url: '/v1/me', headers: { authorization: 'bearer admin-token' } });
  assert.deepEqual(admin.json(), { userId, role: 'admin', scopes: ['*'] });
});

test('nothing else signs in, also not the shortcuts of earlier versions', async (t) => {
  const app = await createApp(t);

  for (const headers of [
    {},
    { authorization: 'Bearer unknown-token' },
    { authorization: 'limited-token' },
    { authorization: 'Bearer dev-admin-token' },
    { 'x-user-id': userId }
  ]) {
    const response = await app.inject({ url: '/v1/me', headers: headers as Record<string, string> });
    assert.equal(response.statusCode, 401, JSON.stringify(headers));
    assert.equal(response.json().code, 'UNAUTHORIZED');
  }

  // The folder helper and the health check have their own addresses, where a token means nothing.
  assert.equal((await app.inject({ url: '/other', headers: { authorization: 'Bearer admin-token' } })).statusCode, 401);
});
