import assert from 'node:assert/strict';
import test from 'node:test';

import Fastify from 'fastify';

import { errorHandlerPlugin } from '../../plugins/error-handler.js';
import { HostAgentService } from '../sources/host-agent.service.js';
import { createAssistantHelperRoutes, createAssistantRoutes } from './assistant.routes.js';

const token = 'a'.repeat(64);
const task = '0a1b2c3d-1111-4111-8111-111111111111';

async function createApp(actor: object | null) {
  const calls: string[] = [];
  const app = Fastify();
  const assistant = {
    read: () => ({ messages: [] }), clear: () => { calls.push('clear'); }, ask: async (input: object) => { calls.push(JSON.stringify(input)); return {}; },
    runAction: async (id: string, call: (method: string, path: string, body?: unknown) => Promise<unknown>, value?: string) => {
      const outcome = await call('PUT', `/projects/${id}/visibility`, { visibility: 'local' }).then((data) => JSON.stringify(data), (error: Error) => `${error.constructor.name}: ${error.message}`);
      calls.push(`${outcome} ${value}`);
      return {};
    },
    dismissAction: () => ({}), undoAction: () => ({}), isWanted: (id: string) => id === task, helperChangedFiles: () => undefined,
    helperReads: () => 'Größe?', helperFinished: (_id: string, result: { status: string }) => { calls.push(result.status); }
  };
  const db = { select: () => ({ from: () => ({ orderBy: () => ({ limit: async () => [{ id: 'owner' }] }) }) }) };
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => { request.auth = actor as never; });
  await app.register(errorHandlerPlugin);
  // Stands for any ordinary route. It sees who asks, like the real ones.
  app.put('/v1/projects/:id/visibility', async (request, reply) => (request.params as { id: string }).id === task
    ? { data: { by: request.headers.authorization, body: request.body } }
    : reply.code(409).send({ code: 'X', message: 'Not now.' }));
  await app.register(createAssistantRoutes({ db: db as never, assistant: assistant as never }), { prefix: '/v1' });
  await app.register(createAssistantHelperRoutes({ agent: new HostAgentService(token), assistant: assistant as never }), { prefix: '/agent/v1' });
  return { app, calls };
}

const owner = { userId: 'owner', role: 'user', scopes: ['*'] };

test('only the person who owns the plan may ask, not even an administrator', async () => {
  const cases: Array<[object | null, number]> = [[owner, 202], [{ ...owner, userId: 'guest' }, 403], [{ userId: 'guest', role: 'admin', scopes: ['*'] }, 403], [{ ...owner, scopes: ['projects:read'] }, 403], [null, 401]];
  for (const [actor, status] of cases) {
    const { app, calls } = await createApp(actor);
    const response = await app.inject({ method: 'POST', url: '/v1/assistant/questions', payload: { question: ' Why? ' } });
    assert.equal(response.statusCode, status, JSON.stringify(actor));
    assert.deepEqual(calls, status === 202 ? ['{"userId":"owner","question":"Why?"}'] : []);
    await app.close();
  }
});

test('empty and endless questions are refused', async () => {
  const { app } = await createApp(owner);
  for (const question of ['  ', 'x'.repeat(4_001)]) {
    assert.equal((await app.inject({ method: 'POST', url: '/v1/assistant/questions', payload: { question } })).statusCode, 400);
  }
  await app.close();
});

test('the prompt and the answer only travel with the token of the folder helper', async () => {
  const { app, calls } = await createApp(null);
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await app.inject({ url: `/agent/v1/assistant-tasks/${task}/prompt` })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: `/agent/v1/assistant-tasks/${task}/result`, payload: { status: 'done' } })).statusCode, 401);
  assert.deepEqual(calls, []);

  const prompt = await app.inject({ url: `/agent/v1/assistant-tasks/${task}/prompt`, headers });
  assert.equal(prompt.body, 'Größe?');
  assert.equal((await app.inject({ method: 'POST', url: `/agent/v1/assistant-tasks/${task}/result`, headers, payload: { status: 'done', output: '{}' } })).statusCode, 200);
  assert.deepEqual(calls, ['done']);
  await app.close();
});

test('a confirmed step goes through the ordinary routes with the sign-in of the person', async () => {
  const { app, calls } = await createApp(owner);
  const run = (id: string) => app.inject({ method: 'POST', url: `/v1/assistant/actions/${id}/run`, headers: { authorization: 'Bearer mine' }, payload: { value: 'typed' } });
  assert.equal((await run(task)).statusCode, 200);
  assert.equal((await run('0a1b2c3d-1111-4111-8111-222222222222')).statusCode, 200);
  assert.deepEqual(calls, ['{"by":"Bearer mine","body":{"visibility":"local"}} typed', 'ActionNotPossibleError: Not now. typed']);
  await app.close();
});

test('nobody else can confirm, decline or undo a step', async () => {
  for (const actor of [{ ...owner, userId: 'guest' }, { userId: 'guest', role: 'admin', scopes: ['*'] }, null]) {
    const { app, calls } = await createApp(actor);
    for (const step of ['run', 'dismiss', 'undo']) {
      assert.equal((await app.inject({ method: 'POST', url: `/v1/assistant/actions/${task}/${step}` })).statusCode, actor ? 403 : 401);
    }
    // The token of the folder helper does not confirm anything either.
    assert.notEqual((await app.inject({ method: 'POST', url: `/v1/assistant/actions/${task}/run`, headers: { authorization: `Bearer ${token}` } })).statusCode, 200);
    assert.deepEqual(calls, []);
    await app.close();
  }
});

test('the folder helper learns whether an answer is still wanted, and may send large changes', async () => {
  const { app } = await createApp(null);
  const headers = { authorization: `Bearer ${token}` };
  assert.equal((await app.inject({ url: `/agent/v1/assistant-tasks/${task}`, headers })).statusCode, 200);
  assert.equal((await app.inject({ url: '/agent/v1/assistant-tasks/0a1b2c3d-1111-4111-8111-222222222222', headers })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/agent/v1/assistant-changes/${task}/result`, payload: { status: 'done' } })).statusCode, 401);
  const files = [{ path: 'a.js', before: null, after: 'x'.repeat(3_000_000) }];
  assert.equal((await app.inject({ method: 'POST', url: `/agent/v1/assistant-tasks/${task}/result`, headers, payload: { status: 'done', output: '{}', files } })).statusCode, 200);
  await app.close();
});
