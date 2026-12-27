import assert from 'node:assert/strict';
import test from 'node:test';

import Fastify from 'fastify';

const { createTestDatabase } = await import('../../test/database.js');
const { authContextPlugin } = await import('../../plugins/auth-context.js');
const { errorHandlerPlugin } = await import('../../plugins/error-handler.js');
const { apiTokens } = await import('../../db/schema.js');
const { hashApiToken } = await import('../api-tokens/token-utils.js');
const { AuthService } = await import('./auth.service.js');
const { createAuthRoutes } = await import('./auth.routes.js');

test('a new password ends the sign-ins of other browsers, and signing out ends its own', async () => {
  const database = await createTestDatabase();
  const app = Fastify();
  app.register(errorHandlerPlugin);
  app.register(authContextPlugin, { dbClient: database.db });
  app.register(createAuthRoutes(new AuthService(database.db)), { prefix: '/v1' });
  const send = (path: string, token: string | null, payload?: object) => app.inject({ method: payload ? 'POST' : 'GET', url: `/v1/auth/${path}`, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload ? { payload } : {}) });
  const works = async (token: string) => (await send('me', token)).statusCode === 200;

  try {
    const owner = { email: 'owner@example.com', password: 'the first password' };
    const here = (await send('register', null, { name: 'Owner', ...owner })).json().data as { token: string; viewer: { userId: string } };
    const signIn = async (password: string) => (await send('login', null, { email: owner.email, password })).json().data?.token as string;
    const elsewhere = await signIn(owner.password);
    await database.db.insert(apiTokens).values({ userId: here.viewer.userId, tokenHash: hashApiToken('made-by-a-person'), tokenLast4: 'rson', role: 'user', scopes: ['projects:read'], label: 'Script' });

    assert.equal((await send('me/change-password', here.token, { currentPassword: 'wrong', newPassword: 'the second password' })).statusCode, 401);
    assert.ok(await works(elsewhere), 'a refused change ends nothing');

    assert.equal((await send('me/change-password', here.token, { currentPassword: owner.password, newPassword: 'the second password' })).statusCode, 200);
    assert.ok(await works(here.token));
    assert.ok(!await works(elsewhere));
    assert.ok(await works('made-by-a-person'));

    const later = await signIn('the second password');
    assert.equal((await send('logout', later, {})).statusCode, 200);
    assert.ok(!await works(later));
    assert.ok(await works(here.token));
    // A token that a person made is ended on the page of tokens, not by leaving the dashboard.
    await send('logout', 'made-by-a-person', {});
    assert.ok(await works('made-by-a-person'));
  } finally {
    await app.close();
    await database.close();
  }
});
