import assert from 'node:assert/strict';
import test from 'node:test';

import { HostAgentService } from './host-agent.service.js';

const token = 'a'.repeat(64);

test('only the configured token is accepted, and an empty configuration accepts nobody', () => {
  const agent = new HostAgentService(token);
  assert.equal(agent.authenticate(`Bearer ${token}`), true);
  assert.equal(agent.authenticate('Bearer wrong'), false);
  assert.equal(agent.authenticate(undefined), false);
  assert.equal(new HostAgentService('').authenticate('Bearer '), false);
});

test('a waiting helper gets new work at once', async () => {
  const agent = new HostAgentService(token);
  const poll = agent.poll(null);
  agent.enqueue({ id: 't1', folderId: null });
  assert.deepEqual(await poll, { id: 't1', folderId: null });
});

test('work is kept until the helper asks, unless it is cancelled', async () => {
  const agent = new HostAgentService(token, Date.now, 5);
  agent.enqueue({ id: 't1', folderId: 'f' });
  agent.enqueue({ id: 't2', folderId: 'f' });
  agent.remove('t1');
  assert.equal((await agent.poll(null))?.id, 't2');
  assert.equal(await agent.poll(null), null);
});

test('work is not handed to a request that was given up', async () => {
  const agent = new HostAgentService(token, Date.now, 5);
  const abandoned = new AbortController();
  const first = agent.poll(null, abandoned.signal);
  abandoned.abort();
  assert.equal(await first, null);
  agent.enqueue({ id: 't1', folderId: null });
  assert.equal((await agent.poll(null))?.id, 't1');
});

test('the helper counts as connected only while it keeps asking', async () => {
  let time = 1_000_000;
  const agent = new HostAgentService(token, () => time, 1);
  assert.equal(agent.isConnected(), false);
  await agent.poll({ computerName: 'LAPTOP' } as never);
  assert.equal(agent.isConnected(), true);
  assert.equal(agent.getHostMetrics()?.computerName, 'LAPTOP');
  time += 60_000;
  assert.equal(agent.isConnected(), false);
  assert.equal(agent.getHostMetrics(), null);
});

test('the helper does not hold up the end of the server', async () => {
  const agent = new HostAgentService(token, Date.now, 60_000);
  const waiting = agent.poll(null);
  agent.stop();
  assert.equal(await waiting, null);
  assert.equal(await agent.poll(null), null);
});
