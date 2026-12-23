import assert from 'node:assert/strict';
import test from 'node:test';

await import('../../test/worker-test-env.js');
const { CaddyIngressManager } = await import('./caddy-ingress-manager.js');

test('the configuration is only loaded when the proxy does not run it yet', async () => {
  let loadedId: string | null = null;
  const loads: string[] = [];
  const manager = new CaddyIngressManager(async () => [], async (method, path, body) => {
    if (method === 'GET') {
      return { status: loadedId !== null && path === `/id/${loadedId}/@id` ? 200 : 404, body: '' };
    }
    loadedId = (JSON.parse(body!) as { apps: { http: { '@id': string } } }).apps.http['@id'];
    loads.push(path);
    return { status: 200, body: '' };
  });

  await Promise.all([manager.syncRoutes(), manager.syncRoutes()]);
  assert.deepEqual(loads, ['/load']);

  // A restarted proxy has forgotten everything.
  loadedId = null;
  await manager.syncRoutes();
  assert.equal(loads.length, 2);
});

test('a rejected configuration is reported and does not block later attempts', async () => {
  let status = 400;
  const manager = new CaddyIngressManager(async () => [], async (method) => (method === 'GET' ? { status: 404, body: '' } : { status, body: 'bad' }));

  await assert.rejects(manager.syncRoutes(), /CADDY_CONFIG_REJECTED: 400 bad/);
  status = 200;
  await manager.syncRoutes();
});

test('notices when the proxy was restarted without its routes', async () => {
  let loaded = false;
  const manager = new CaddyIngressManager(async () => [], async (method) => {
    if (method === 'POST') { loaded = true; return { status: 200, body: '' }; }
    return { status: loaded ? 200 : 404, body: '' };
  });
  assert.equal(await manager.hasLostRoutes(), false, 'nothing was loaded yet');
  await manager.syncRoutes();
  assert.equal(await manager.hasLostRoutes(), false);
  loaded = false;
  assert.equal(await manager.hasLostRoutes(), true);
});
