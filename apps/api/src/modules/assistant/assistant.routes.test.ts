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
    helperReads: () => 'Größe?', helperFinished: (_id: string, result: { status: string }) => { calls.push(result.status); }
  };
  const db = { select: () => ({ from: () => ({ orderBy: () => ({ limit: async () => [{ id: 'owner' }] }) }) }) };
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => { request.auth = actor as never; });
  await app.register(errorHandlerPlugin);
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
