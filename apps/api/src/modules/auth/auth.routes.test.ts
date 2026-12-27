import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { createTokenDatabase } = await import('../../test/sign-in.js');
const { authContextPlugin } = await import('../../plugins/auth-context.js');
const { errorHandlerPlugin } = await import('../../plugins/error-handler.js');
const { createAuthRoutes } = await import('./auth.routes.js');

const userId = '00000000-0000-0000-0000-000000000010';
const headers = { authorization: 'Bearer viewer-token-123' };

async function createApp(t: TestContext) {
  const notUsed = async (): Promise<never> => { throw new Error('not used in this test'); };
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, { dbClient: createTokenDatabase([{ token: 'viewer-token-123', userId, scopes: ['projects:read'] }]) });
  app.register(createAuthRoutes({
    isRegistrationOpen: async () => true,
    getViewer: async (actor) => ({ ...actor, user: { id: actor.userId, name: 'Viewer User', email: 'viewer@example.com' } }),
    upsertViewerProfile: async (actor, input) => ({ ...actor, user: { id: actor.userId, ...input } }),
    register: notUsed, login: notUsed, changePassword: notUsed, signOut: notUsed
  }), { prefix: '/v1' });
  await app.ready();
  return app;
}

test('auth me returns the signed-in account without requiring extra scopes', async (t) => {
  const app = await createApp(t);
  const response = await app.inject({ url: '/v1/auth/me', headers });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    data: { userId, role: 'user', scopes: ['projects:read'], user: { id: userId, name: 'Viewer User', email: 'viewer@example.com' } }
  });
});

test('the profile can be changed, and has to be complete', async (t) => {
  const app = await createApp(t);

  const saved = await app.inject({ method: 'PUT', url: '/v1/auth/me/profile', headers, payload: { name: ' New Name ', email: 'new@example.com' } });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().data.user, { id: userId, name: 'New Name', email: 'new@example.com' });

  const incomplete = await app.inject({ method: 'PUT', url: '/v1/auth/me/profile', headers, payload: { name: '', email: 'no address' } });
  assert.equal(incomplete.statusCode, 400);
});

test('auth me rejects requests without a token', async (t) => {
  const app = await createApp(t);
  const response = await app.inject({ url: '/v1/auth/me' });

  assert.equal(response.statusCode, 401);
  assert.equal(response.json().code, 'UNAUTHORIZED');
});
