import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');

const { env } = await import('../config/env.js');
const { DeploymentStateRepository } = await import('./deployment-state.repository.js');

interface RecordedQuery {
  text: string;
  params: unknown[] | undefined;
}

class MockPool {
  readonly queries: RecordedQuery[] = [];

  constructor(
    private readonly onQuery?: (text: string, params: unknown[] | undefined) => void | Promise<void>
  ) {}

  async query(text: string, params?: unknown[]) {
    this.queries.push({ text, params });
    await this.onQuery?.(text, params);
    return { rows: [] };
  }
}

const successInput = {
  deploymentId: 'dep-123',
  containerId: 'container-123',
  imageTag: 'image-tag',
  internalPort: 3000,
  hostPort: 3100,
  runtimeUrl: 'https://demo.example.test',
  projectId: 'proj-123',
  projectSlug: 'demo-project',
  routeHosts: [`demo-project.${env.PLATFORM_DOMAIN}`]
};

test('markRunning supersedes the previous version and commits on one connection', async () => {
  const pool = new MockPool();
  const repository = new DeploymentStateRepository(pool);

  await repository.markRunning({ ...successInput, routeHosts: ['shop.localhost'] });

  const statements = pool.queries.map((query) => query.text.replace(/\s+/g, ' ').trim());
  assert.equal(statements[0], 'begin');
  assert.match(statements[1] ?? '', /set status = 'superseded'/);
  assert.match(statements[2] ?? '', /set status = 'running'/);
  assert.match(statements[3] ?? '', /insert into containers/);
  // Another project's host must never be taken over.
  assert.match(statements[4] ?? '', /insert into domains .* where domains\.project_id = excluded\.project_id/);
  assert.equal(statements[5], 'commit');
});

test('markRunning uses a dedicated connection when the pool offers one', async () => {
  const pool = new MockPool();
  const client = new MockPool();
  let released = 0;
  const repository = new DeploymentStateRepository({
    query: (text: string, params?: unknown[]) => pool.query(text, params),
    connect: async () => ({ query: (text: string, params?: unknown[]) => client.query(text, params), release: () => { released += 1; } })
  });

  await repository.markRunning(successInput);

  assert.equal(pool.queries.length, 0);
  assert.equal(client.queries.at(-1)?.text, 'commit');
  assert.equal(released, 1);
});

test('markRunning preserves the original write error when rollback also fails', async () => {
  const pool = new MockPool(async (text) => {
    if (/insert into containers/i.test(text)) {
      throw new Error('container write failed');
    }
    if (text === 'rollback') {
      throw new Error('rollback unavailable');
    }
  });

  await assert.rejects(
    new DeploymentStateRepository(pool).markRunning(successInput),
    /container write failed \(rollback failed: rollback unavailable\)/
  );
});

test('markStatusFailed clears runtimeUrl when marking a deployment failed', async () => {
  const pool = new MockPool();
  const repository = new DeploymentStateRepository(pool);

  await repository.markStatusFailed('dep-failed', { code: 'X', message: 'it broke' });

  assert.equal(pool.queries.length, 1);
  assert.match(pool.queries[0]?.text ?? '', /update deployments/i);
  assert.match(pool.queries[0]?.text ?? '', /runtime_url = null/i);
  assert.deepEqual(pool.queries[0]?.params, ['dep-failed', 'X', 'it broke']);
});
