import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import Fastify from 'fastify';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { createTokenDatabase } = await import('../../test/sign-in.js');
const { authContextPlugin } = await import('../../plugins/auth-context.js');
const { errorHandlerPlugin } = await import('../../plugins/error-handler.js');
const { createProjectDatabasesRoutes } = await import('./project-databases.routes.js');

const ownerUserId = '00000000-0000-0000-0000-000000000010';
const outsiderUserId = '00000000-0000-0000-0000-000000000030';
const projectId = '10000000-0000-0000-0000-000000000001';
const databaseId = '20000000-0000-0000-0000-000000000001';
const databaseUrl = `/v1/projects/${projectId}/databases/${databaseId}`;

/** The routes with a service that only notes what it was asked to do. */
async function createApp(t: TestContext) {
  const calls: Array<[method: string, input: unknown]> = [];
  const service = new Proxy({}, {
    get: (_target, method: string) => async (input: unknown) => {
      calls.push([method, input]);
      return method === 'listProjectDatabases' ? [{ id: 'db-1', name: 'primary-db' }] : { id: 'db-1' };
    }
  });
  const app = Fastify({ logger: false });
  t.after(() => app.close());
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, {
    dbClient: createTokenDatabase([
      { token: 'owner', userId: ownerUserId, scopes: ['projects:read', 'projects:write'] },
      { token: 'reader', userId: ownerUserId, scopes: ['projects:read'] },
      { token: 'outsider', userId: outsiderUserId, scopes: ['projects:read', 'projects:write'] }
    ])
  });
  app.register(createProjectDatabasesRoutes(
    service as never,
    { getProjectById: async () => ({ id: projectId, userId: ownerUserId }) } as never
  ), { prefix: '/v1' });
  await app.ready();

  return {
    calls,
    send: (token: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
      app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) })
  };
}

test('the owner can list the databases of a project', async (t) => {
  const { send } = await createApp(t);
  const response = await send('reader', 'GET', `/v1/projects/${projectId}/databases`);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { data: [{ id: 'db-1', name: 'primary-db' }] });
});

test('every change reaches the service with the ids of the address', async (t) => {
  const { send, calls } = await createApp(t);
  const responses = [
    await send('owner', 'POST', `/v1/projects/${projectId}/databases`, { name: 'primary-db', serviceNames: ['app'] }),
    await send('owner', 'POST', `${databaseUrl}/reconcile`),
    await send('owner', 'POST', `${databaseUrl}/rotate-credentials`),
    await send('owner', 'PUT', `${databaseUrl}/service-links`, { serviceNames: ['app'] }),
    await send('owner', 'PUT', `${databaseUrl}/verify-tls`, { enabled: true }),
    await send('owner', 'DELETE', databaseUrl)
  ];

  assert.deepEqual(responses.map((response) => response.statusCode), [201, 200, 200, 200, 200, 204]);
  assert.deepEqual(calls, [
    ['createProjectDatabase', { projectId, name: 'primary-db', serviceNames: ['app'] }],
    ['reconcileProjectDatabase', { projectId, databaseId }],
    ['rotateProjectDatabaseCredentials', { projectId, databaseId }],
    ['updateProjectDatabaseServiceLinks', { projectId, databaseId, serviceNames: ['app'] }],
    ['setProjectDatabaseVerifyTls', { projectId, databaseId, verifyTls: true }],
    ['removeProjectDatabase', { projectId, databaseId }]
  ]);
});

test('a token that may only read, and other accounts, cannot change a database', async (t) => {
  const { send, calls } = await createApp(t);

  const readOnly = await send('reader', 'POST', `/v1/projects/${projectId}/databases`, { name: 'primary-db' });
  assert.equal(readOnly.statusCode, 403);
  assert.equal(readOnly.json().code, 'FORBIDDEN_TOKEN_SCOPE');

  for (const [method, url] of [['GET', `/v1/projects/${projectId}/databases`], ['POST', `${databaseUrl}/rotate-credentials`], ['DELETE', databaseUrl]] as const) {
    const response = await send('outsider', method, url);
    assert.equal(response.statusCode, 403);
    assert.equal(response.json().code, 'FORBIDDEN_PROJECT_ACCESS');
  }
  assert.deepEqual(calls, []);
});
