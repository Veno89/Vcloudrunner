import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { buildServer } = await import('./build-server.js');
const { env } = await import('../config/env.js');

async function withEnvOverrides(
  overrides: Partial<typeof env>,
  run: () => Promise<void>
) {
  const originalValues = Object.fromEntries(
    Object.keys(overrides).map((key) => [key, env[key as keyof typeof env]])
  );

  Object.assign(env, overrides);

  try {
    await run();
  } finally {
    Object.assign(env, originalValues);
  }
}

function createBuildServerDependencies(closeQueue: () => Promise<void> = async () => undefined) {
  let queueCloseCalls = 0;

  return {
    deploymentQueue: {
      async close() {
        queueCloseCalls += 1;
        await closeQueue();
      }
    },
    getQueueCloseCalls: () => queueCloseCalls
  };
}

test('buildServer exposes health endpoint with request id and closes injected dependencies', async () => {
  const dependencies = createBuildServerDependencies();
  const app = buildServer(dependencies);

  const res = await app.inject({
    method: 'GET',
    url: '/health'
  });

  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { status: 'ok' });
  assert.ok(res.headers['x-request-id']);

  await app.close();

  assert.equal(dependencies.getQueueCloseCalls(), 1);
});

test('the server stops at once although the folder helper waits for work', async () => {
  await withEnvOverrides({ HOST_AGENT_TOKEN: 'a'.repeat(64) }, async () => {
    const app = buildServer(createBuildServerDependencies());
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const waiting = fetch(`${address}/agent/v1/poll`, { method: 'POST', headers: { authorization: `Bearer ${'a'.repeat(64)}`, 'content-type': 'application/json' }, body: '{}' });
    await new Promise((done) => setTimeout(done, 200));
    const started = Date.now();
    await app.close();
    assert.ok(Date.now() - started < 3_000, 'took too long to stop');
    assert.equal((await waiting).status, 200);
  });
});

test('buildServer applies allowlisted CORS headers for configured origins', async () => {
  await withEnvOverrides({
    CORS_ALLOWED_ORIGINS: 'https://allowed.example.com',
    CORS_ALLOW_CREDENTIALS: true
  }, async () => {
    const dependencies = createBuildServerDependencies();
    const app = buildServer(dependencies);

    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        origin: 'https://allowed.example.com'
      }
    });

    await app.close();

    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['access-control-allow-origin'], 'https://allowed.example.com');
    assert.equal(res.headers['access-control-allow-credentials'], 'true');
  });
});

test('buildServer rejects disallowed CORS origins with an explicit 403 response', async () => {
  await withEnvOverrides({
    CORS_ALLOWED_ORIGINS: 'https://allowed.example.com',
    CORS_ALLOW_CREDENTIALS: true
  }, async () => {
    const dependencies = createBuildServerDependencies();
    const app = buildServer(dependencies);

    const res = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        origin: 'https://blocked.example.com'
      }
    });

    await app.close();

    assert.equal(res.statusCode, 403);
    assert.equal(res.headers['access-control-allow-origin'], undefined);
    assert.ok(res.headers['x-request-id']);
    assert.deepEqual(JSON.parse(res.body), {
      code: 'REQUEST_ERROR',
      message: 'Origin not allowed by CORS',
      requestId: res.headers['x-request-id']
    });
  });
});

test('buildServer enforces configured rate limits and exposes rate-limit headers', async () => {
  await withEnvOverrides({
    API_RATE_LIMIT_MAX: 1,
    API_RATE_LIMIT_WINDOW_MS: 60_000,
    API_RATE_LIMIT_ALLOWLIST: ''
  }, async () => {
    const dependencies = createBuildServerDependencies();
    const app = buildServer(dependencies);

    const firstRes = await app.inject({
      method: 'GET',
      url: '/health'
    });
    const secondRes = await app.inject({
      method: 'GET',
      url: '/health'
    });

    await app.close();

    assert.equal(firstRes.statusCode, 200);
    assert.equal(firstRes.headers['x-ratelimit-limit'], '1');
    assert.ok(firstRes.headers['x-ratelimit-remaining']);
    assert.ok(firstRes.headers['x-ratelimit-reset']);
    assert.equal(secondRes.statusCode, 429);
  });
});

test('buildServer ignores forwarded allowlist IPs when trust proxy is disabled', async () => {
  await withEnvOverrides({
    TRUST_PROXY: false,
    API_RATE_LIMIT_MAX: 1,
    API_RATE_LIMIT_WINDOW_MS: 60_000,
    API_RATE_LIMIT_ALLOWLIST: '203.0.113.10'
  }, async () => {
    const dependencies = createBuildServerDependencies();
    const app = buildServer(dependencies);

    const firstRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-forwarded-for': '203.0.113.10'
      }
    });
    const secondRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-forwarded-for': '203.0.113.10'
      }
    });

    await app.close();

    assert.equal(firstRes.statusCode, 200);
    assert.equal(secondRes.statusCode, 429);
  });
});

test('buildServer honors forwarded allowlist IPs when trust proxy is enabled', async () => {
  await withEnvOverrides({
    TRUST_PROXY: true,
    API_RATE_LIMIT_MAX: 1,
    API_RATE_LIMIT_WINDOW_MS: 60_000,
    API_RATE_LIMIT_ALLOWLIST: '203.0.113.10'
  }, async () => {
    const dependencies = createBuildServerDependencies();
    const app = buildServer(dependencies);

    const firstRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-forwarded-for': '203.0.113.10'
      }
    });
    const secondRes = await app.inject({
      method: 'GET',
      url: '/health',
      headers: {
        'x-forwarded-for': '203.0.113.10'
      }
    });

    await app.close();

    assert.equal(firstRes.statusCode, 200);
    assert.equal(secondRes.statusCode, 200);
  });
});

test('buildServer still closes cleanly when the queue cannot be closed', async () => {
  const dependencies = createBuildServerDependencies(async () => {
    throw new Error('queue close failed');
  });
  const app = buildServer(dependencies);

  await app.ready();
  await app.close();

  assert.equal(dependencies.getQueueCloseCalls(), 1);
});

test('buildServer has no addresses of removed functions', async () => {
  const app = buildServer(createBuildServerDependencies());
  await app.ready();
  const removed = ['/health/queue', '/health/worker', '/metrics/queue', '/v1/project-invitations/claim/abcdefgh', '/v1/projects/10000000-0000-0000-0000-000000000001/members'];
  const codes = await Promise.all(removed.map(async (url) => (await app.inject({ url })).statusCode));
  await app.close();
  assert.deepEqual(codes, removed.map(() => 404));
});
