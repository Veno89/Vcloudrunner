import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { AccessStateReader } = await import('./access-state.js');

function read(input: { hostIp?: string; tunnel?: number | 'silent' }) {
  return new AccessStateReader(
    { getContainer: () => ({ inspect: async () => ({ HostConfig: { PortBindings: { '8000/tcp': [{ HostIp: '0.0.0.0' }], '8100/tcp': [{ HostIp: input.hostIp ?? '127.0.0.1' }] } } }) }) } as never,
    { findContainerByLabels: async (labels) => (labels['com.docker.compose.service'] === 'edge' || (labels['com.docker.compose.service'] === 'cloudflared' && input.tunnel !== undefined) ? 'id' : null) },
    () => true,
    (async () => { if (input.tunnel === 'silent') throw new Error('refused'); return new Response(JSON.stringify({ readyConnections: input.tunnel })); }) as typeof fetch
  ).read();
}

test('home-network access is read from the published ports', async () => {
  assert.deepEqual(await read({}), { homeNetwork: false, tunnel: 'off', wall: true });
  assert.equal((await read({ hostIp: '0.0.0.0' })).homeNetwork, true);
  assert.equal((await read({ hostIp: '' })).homeNetwork, true);
});

test('a tunnel only counts as connected when it says so itself', async () => {
  assert.equal((await read({ tunnel: 4 })).tunnel, 'connected');
  assert.equal((await read({ tunnel: 0 })).tunnel, 'connecting');
  assert.equal((await read({ tunnel: 'silent' })).tunnel, 'connecting');
});
