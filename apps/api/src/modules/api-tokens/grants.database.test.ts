import assert from 'node:assert/strict';
import test from 'node:test';

import Fastify from 'fastify';

const { createTestDatabase } = await import('../../test/database.js');
const { authContextPlugin } = await import('../../plugins/auth-context.js');
const { errorHandlerPlugin } = await import('../../plugins/error-handler.js');
const { ApiTokensService } = await import('./api-tokens.service.js');
const { createApiTokensRoutes } = await import('./api-tokens.routes.js');

test('a token cannot make itself more powerful', async () => {
  const database = await createTestDatabase();
  const service = new ApiTokensService(database.db);
  const app = Fastify();
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, { dbClient: database.db });
  app.register(createApiTokensRoutes(service), { prefix: '/v1' });

  try {
    const { id: userId } = await database.addUser();
    const owner = await service.createForUser({ userId, role: 'user' });
    const small = await service.createForUser({ userId, role: 'user', scopes: ['tokens:write', 'logs:read'] });
    const post = async (path: string, token: string, payload = {}) => (await app.inject({ method: 'POST', url: `/v1/users/${userId}/api-tokens${path}`, headers: { authorization: `Bearer ${token}` }, payload })).statusCode;

    assert.equal(await post('', small.token, { scopes: ['logs:read'] }), 201);
    assert.equal(await post('', small.token, { scopes: ['environment:read'] }), 403);
    assert.equal(await post('', small.token), 403, 'without a list, a token gets every right of a person');
    assert.equal(await post('', small.token, { role: 'admin' }), 403);
    assert.equal(await post(`/${owner.record.id}/rotate`, small.token), 403, 'its new value would be shown');
    assert.equal(await post(`/${small.record.id}/rotate`, small.token), 201);

    assert.equal(await post('', owner.token, { scopes: ['environment:write'] }), 201);
    assert.equal(await post('', owner.token, { role: 'admin' }), 403);
  } finally {
    await app.close();
    await database.close();
  }
});
