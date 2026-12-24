import assert from 'node:assert/strict';
import http from 'node:http';
import type { Socket } from 'node:net';
import test from 'node:test';

import Fastify from 'fastify';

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
