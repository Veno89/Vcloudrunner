import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { DeploymentRunner } = await import('./deployment-runner.js');

function createHarness() {
  const calls: string[] = [];
  const saved: Array<[string, string]> = [];
  const runtime = {
    listManagedContainers: async () => [{ id: 'old', name: 'old', state: 'running', projectId: 'p1', serviceName: 'app', deploymentId: 'd-old' }, { id: 'new', name: 'new', state: 'running', projectId: 'p1', serviceName: 'app', deploymentId: 'd-new' }],
    stopContainer: async (id: string) => { calls.push(`stop ${id}`); },
    removeContainer: async (id: string) => { calls.push(`remove ${id}`); },
    readLogs: async (id: string) => { calls.push(`read ${id}`); return '2026-12-26T10:00:00.1Z started\0\n2026-12-26T10:00:01.1Z Error: x\n'; },
    startContainer: async (input: { env: Record<string, string> }) => { calls.push(`start${input.env.VCLOUDRUNNER_WAIT_FOR_RELEASE ? ' and wait' : ''}`); return { containerId: 'new' }; },
    exec: async (_id: string, command: string[]) => { calls.push(command.at(-1)!); return { exitCode: 0, output: '' }; }
  };
  const runner = new DeploymentRunner(
    { prepareImage: async () => ({ imageTag: 'vcloudrunner/shop:x', generated: true }), removeImage: async () => undefined } as never, runtime as never,
    { ensure: async () => 'net' } as never, { waitUntilReady: async () => undefined }, { getAuthorityCertificate: async () => 'ca' }, async () => null,
    async (id, text) => { if (id === 'broken') throw new Error('no database'); saved.push([id, text]); }
  );
  return { runner, calls, saved };
}

const job = (source: object) => ({ deploymentId: 'd-new', projectId: 'p1', projectSlug: 'shop', serviceName: 'app', source, build: { kind: 'node', releaseCommand: 'npm run migrate' }, runtime: { containerPort: 3000, memoryMb: 256, cpuMillicores: 1000 } }) as never;
const hooks = { signal: new AbortController().signal, onStage: () => undefined, onLog: () => undefined } as never;

test('the messages of the replaced version are kept before its container goes', async () => {
  const { runner, calls, saved } = createHarness();
  await runner.retirePrevious(job({ type: 'git' }));
  assert.deepEqual(calls, ['stop old', 'read old', 'remove old']);
  assert.deepEqual(saved, [['d-old', '2026-12-26T10:00:00.1Z started\n2026-12-26T10:00:01.1Z Error: x\n']]);
});

test('changed settings prepare the application again, going back to an earlier version does not', async () => {
  const run = async (source: object) => {
    const { runner, calls } = createHarness();
    await runner.run(job(source), { env: {} }, hooks);
    return calls.filter((call) => call.startsWith('start') || call.includes('migrate')).join(' > ');
  };
  const prepared = 'start and wait > (npm run migrate) 2>&1 && touch /tmp/vcloudrunner-released';
  assert.equal(await run({ type: 'git' }), prepared);
  assert.equal(await run({ type: 'built-image', imageTag: 'x', fromDeploymentId: 'd-old', prepare: true }), prepared);
  assert.equal(await run({ type: 'built-image', imageTag: 'x', fromDeploymentId: 'd-old' }), 'start');
});
