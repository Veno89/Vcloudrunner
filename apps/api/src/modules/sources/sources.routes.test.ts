import assert from 'node:assert/strict';
import http from 'node:http';
import type { Socket } from 'node:net';
import test from 'node:test';

import Fastify from 'fastify';

import { FolderImportNotFoundError } from '../../server/domain-errors.js';

import { HostAgentService } from './host-agent.service.js';
import { createHostAgentRoutes } from './sources.routes.js';

const token = 'a'.repeat(64);

test('requests of the folder helper leave nothing behind on a connection that stays open', async () => {
  const app = Fastify();
  const sockets = new Set<Socket>();
  app.server.on('connection', (socket) => sockets.add(socket));
  await app.register(createHostAgentRoutes({ agent: new HostAgentService(token, Date.now, 1), folderImports: {} as never }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

  const poll = () => new Promise<number | undefined>((resolve, reject) => {
    const { port } = app.server.address() as { port: number };
    http.request({ agent, port, host: '127.0.0.1', path: '/poll', method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, (response) => {
      response.resume().on('end', () => resolve(response.statusCode));
    }).on('error', reject).end('{}');
  });

  try {
    assert.equal(await poll(), 200);
    const [socket] = sockets;
    const before = socket!.listenerCount('close');
    for (let attempt = 0; attempt < 5; attempt += 1) await poll();
    assert.equal(sockets.size, 1);
    assert.equal(socket!.listenerCount('close'), before);
  } finally {
    agent.destroy();
    await app.close();
  }
});

test('the folder helper reports new commits, and learns when nobody waits any more', async () => {
  const app = Fastify();
  const id = '11111111-1111-4111-8111-111111111111';
  const calls: unknown[] = [];
  let active = true;
  const folderImports = {
    requireActive: async () => { if (!active) throw new FolderImportNotFoundError(); },
    fetching: async (task: string) => calls.push(['fetching', task]),
    finish: async (task: string, result: unknown) => calls.push([task, result])
  };
  await app.register(createHostAgentRoutes({ agent: new HostAgentService(token, Date.now, 1), folderImports: folderImports as never }));
  const send = (method: 'GET' | 'POST', path: string, payload?: object) => app.inject({ method, url: `/tasks/${id}${path}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

  try {
    assert.equal((await send('POST', '/fetching', {})).statusCode, 200);
    assert.equal((await send('GET', '')).statusCode, 200);
    assert.equal((await send('POST', '/result', { status: 'done', unreadable: 0, newCommits: 3 })).statusCode, 200);
    active = false;
    assert.ok((await send('GET', '')).statusCode >= 400);
    assert.deepEqual(calls, [['fetching', id], [id, { status: 'done', unreadable: 0, newCommits: 3 }]]);
  } finally {
    await app.close();
  }
});
