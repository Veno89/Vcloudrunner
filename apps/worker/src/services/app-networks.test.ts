import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { AppNetworks, projectNetworkName } = await import('./app-networks.js');

function createHarness(options: { existing?: Array<{ name: string; subnets: string[]; containerIds: string[] }>; overlapping?: string[] } = {}) {
  const networks = [...(options.existing ?? [])];
  const calls: string[] = [];
  const service = new AppNetworks({
    listNetworks: async () => networks.map((network) => ({ id: network.name, ...network })),
    createNetwork: async (input: { name: string; subnet?: string }) => {
      if (input.subnet && options.overlapping?.includes(input.subnet)) {
        throw new Error('Pool overlaps with other one on this address space');
      }
      calls.push(`create ${input.name} ${input.subnet}`);
      networks.push({ name: input.name, subnets: input.subnet ? [input.subnet] : [], containerIds: [] });
    },
    findContainerByLabels: async (labels: Record<string, string>) => labels['com.docker.compose.service']!,
    connectToNetwork: async (network: string, container: string, aliases: string[]) => { calls.push(`connect ${container} ${aliases.join()}`.trim()); }
  } as never, async (projectId: string) => projectId === 'legacy');
  return { service, calls };
}

test('project networks sort after the platform network', () => {
  assert.ok(projectNetworkName('00000000-0000') > 'vcloudrunner-platform');
});

test('a new project network connects only the proxy and the application databases', async () => {
  const { service, calls } = createHarness({
    existing: [{ name: 'other', subnets: ['10.213.0.0/24'], containerIds: [] }],
    overlapping: ['10.213.1.0/24']
  });
  const name = await service.ensure('11111111-2222-3333');
  assert.deepEqual(calls, [`create ${name} 10.213.2.0/24`, 'connect caddy', 'connect apps-postgres vcloudrunner-database']);
});

test('a complete network is left alone', async () => {
  const name = projectNetworkName('p1');
  const { service, calls } = createHarness({ existing: [{ name, subnets: [], containerIds: ['caddy', 'apps-postgres'] }] });
  await service.ensure('p1');
  assert.deepEqual(calls, []);
});

test('only a project with a database of an early version reaches the platform database server', async () => {
  const { service, calls } = createHarness({ existing: [{ name: projectNetworkName('legacy'), subnets: [], containerIds: ['caddy', 'apps-postgres'] }] });
  await service.ensure('legacy');
  assert.deepEqual(calls, ['connect postgres postgres']);
});

test('a network can be removed although the proxy is attached again at that moment', async () => {
  const name = projectNetworkName('p1');
  const calls: string[] = [];
  let present = true;
  let refusals = 1;
  const service = new AppNetworks({
    listNetworks: async () => (present ? [{ name, subnets: [], containerIds: ['caddy'] }] : []),
    disconnectFromNetwork: async (_name: string, id: string) => { calls.push(`disconnect ${id}`); },
    removeNetwork: async () => {
      if (refusals > 0) { refusals -= 1; throw new Error('error while removing network: network has active endpoints'); }
      present = false;
    }
  } as never);
  await service.remove('p1');
  assert.deepEqual(calls, ['disconnect caddy', 'disconnect caddy']);

  present = true;
  refusals = 100;
  await assert.rejects(service.remove('p1'), /active endpoints/);
});

test('a check of many projects asks Docker only once', async () => {
  const members = ['caddy', 'apps-postgres'];
  let lists = 0;
  let searches = 0;
  const calls: string[] = [];
  const service = new AppNetworks({
    listNetworks: async () => { lists += 1; return ['p1', 'p2', 'p3'].map((id) => ({ id, name: projectNetworkName(id), subnets: [], containerIds: id === 'p3' ? ['caddy'] : members })); },
    findContainerByLabels: async (labels: Record<string, string>) => { searches += 1; return labels['com.docker.compose.service']!; },
    connectToNetwork: async (network: string, container: string) => { calls.push(`${network} ${container}`); }
  } as never);
  const state = await service.readState();
  for (const id of ['p1', 'p2', 'p3']) await service.ensure(id, state);
  assert.deepEqual({ lists, searches, calls }, { lists: 1, searches: 2, calls: [`${projectNetworkName('p3')} apps-postgres`] });
});
