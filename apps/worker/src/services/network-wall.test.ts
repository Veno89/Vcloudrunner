import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { projectNetworkName } = await import('./app-networks.js');
const { NetworkWall, renderWall } = await import('./network-wall.js');

const network = (projectId: string, subnet: string) => ({ id: projectId, name: projectNetworkName(projectId), subnets: [subnet], containerIds: [] });
const setOf = (rules: string, name: string) => new RegExp(`set ${name} .*elements = \\{ ([^}]*) \\}`).exec(rules)?.[1]?.split(', ') ?? [];

function createWall(input: { networks?: Array<ReturnType<typeof network>>; open?: () => Promise<string[]>; apply?: (rules: string) => Promise<void> }) {
  const applied: string[] = [];
  const wall = new NetworkWall({ listNetworks: async () => input.networks ?? [] }, input.open ?? (async () => []), input.apply ?? (async (rules) => { applied.push(rules); }));
  return { wall, applied };
}

test('applications reach their own services and the internet, and nothing at home', () => {
  const rules = renderWall({ applications: ['10.213.0.0/16'], open: [] });
  const forward = rules.slice(rules.indexOf('chain forward'), rules.indexOf('chain input'));
  const order = ['ct direction reply accept', 'ip saddr != @applications accept', 'ip saddr @open accept', 'ip daddr @applications accept', 'ip daddr @not_internet ct state established', 'ip daddr @not_internet reject with icmpx'].map((rule) => forward.indexOf(rule));
  assert.ok(order.every((position) => position > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  for (const range of ['192.168.0.0/16', '10.0.0.0/8', '172.16.0.0/12', '169.254.0.0/16', '100.64.0.0/10']) assert.ok(setOf(rules, 'not_internet').includes(range));
  // Replacing the table is one step, so there is no moment without rules.
  assert.match(rules, /^add table inet vcloudrunner\ndelete table inet vcloudrunner\ntable inet vcloudrunner \{/);
});

test('only the network of an allowed project gets through', async () => {
  const { wall, applied } = createWall({
    networks: [network('11111111-aaaa', '10.213.1.0/24'), network('22222222-bbbb', '10.213.2.0/24'), { ...network('x', '172.30.0.0/16'), name: 'somebody-else' }],
    open: async () => ['22222222-bbbb', '33333333-gone']
  });
  await wall.keepCurrent();
  assert.deepEqual(setOf(applied[0]!, 'open'), ['10.213.2.0/24']);
  assert.deepEqual(setOf(applied[0]!, 'applications'), ['10.213.0.0/16']);
});

test('a project outside of the usual range is kept out as well', async () => {
  const { wall, applied } = createWall({ networks: [network('11111111-aaaa', '172.25.0.0/16')] });
  await wall.keepCurrent();
  assert.deepEqual(setOf(applied[0]!, 'applications'), ['10.213.0.0/16', '172.25.0.0/16']);
});

test('the rules are only written when something changed', async () => {
  let open: string[] = [];
  const { wall, applied } = createWall({ networks: [network('11111111-aaaa', '10.213.1.0/24')], open: async () => open });
  assert.equal(wall.stands, null);
  await wall.keepCurrent();
  await wall.keepCurrent();
  assert.equal(applied.length, 1);
  assert.equal(wall.stands, true);
  open = ['11111111-aaaa'];
  await wall.keepCurrent();
  assert.equal(applied.length, 2);
});

test('a wall that could not be built says so, and is tried again', async () => {
  let works = false;
  const { wall } = createWall({ apply: async () => { if (!works) throw new Error('Operation not permitted'); } });
  await assert.rejects(wall.keepCurrent(), /not permitted/);
  assert.equal(wall.stands, false);
  works = true;
  await wall.keepCurrent();
  assert.equal(wall.stands, true);
});

test('while the database starts, the wall is closed for everybody; later the last state stays', async () => {
  let answers = false;
  const { wall, applied } = createWall({ networks: [network('11111111-aaaa', '10.213.1.0/24')], open: async () => { if (!answers) throw new Error('starting up'); return ['11111111-aaaa']; } });
  await wall.keepCurrent();
  assert.deepEqual(setOf(applied[0]!, 'open'), []);
  answers = true;
  await wall.keepCurrent();
  assert.deepEqual(setOf(applied[1]!, 'open'), ['10.213.1.0/24']);
  answers = false;
  await assert.rejects(wall.keepCurrent());
  assert.equal(applied.length, 2);
});
