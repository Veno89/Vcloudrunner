import assert from 'node:assert/strict';
import test from 'node:test';

import { renderCaddyConfig, type AppRoute } from './caddy-config.js';

const app: AppRoute = {
  projectId: 'p1', name: 'Shop', localHosts: ['shop.localhost'], publicHosts: ['shop.example.com'],
  visibility: 'local', localHttps: false, networkPort: 8100, accessToken: null, upstream: 'abc123:3000'
};

function render(apps: AppRoute[]) {
  const { config, id } = renderCaddyConfig({
    apps, adminSocket: '/run/admin.sock', dashboardUpstream: 'dashboard:3001', apiUpstream: 'api:4000', platformDomain: 'localhost', httpsPort: 443, domainCheckToken: 'check-token', internalToken: 'internal-token'
  });
  const servers = (config as { apps: { http: { servers: Record<string, { listen: string[]; routes: unknown[] }> } } }).apps.http.servers;
  return { config, id, servers, text: (name: string) => JSON.stringify(servers[name]) };
}

test('a local application is only served on the local listener', () => {
  const { servers, text } = render([app]);

  assert.deepEqual(Object.keys(servers).sort(), ['dashboard', 'internal', 'local', 'public']);
  assert.match(text('local'), /shop\.localhost.*abc123:3000/);
  assert.doesNotMatch(text('public'), /abc123/);
});

test('a home-network application gets its own port and nothing else', () => {
  const { servers, text } = render([{ ...app, visibility: 'network' }]);

  assert.deepEqual(servers['network-8100']?.listen, [':8100']);
  assert.match(text('network-8100'), /abc123:3000/);
  assert.match(text('network-8100'), /upgrade-insecure-requests/);
  assert.doesNotMatch(text('public'), /abc123/);
});

test('a password stands in front of other devices, and never in front of this computer', () => {
  const secret = { ...app, projectId: '11111111-2222-4333-8444-555555555555', accessToken: 'f'.repeat(64), publicHosts: ['shop.example.com'] };
  for (const [visibility, name] of [['network', 'network-8100'], ['public', 'public']] as const) {
    const { servers, text } = render([{ ...secret, visibility }]);
    const { routes } = (JSON.parse(JSON.stringify(servers[name]!.routes)) as Array<{ handle: Array<{ handler: string; routes?: Array<{ match?: unknown[]; handle: Array<{ handler: string; uri?: string }> }> }> }>)
      .flatMap((route) => route.handle).find((handler) => handler.handler === 'subroute')!;
    assert.deepEqual(routes!.map((route) => route.handle.map((handler) => handler.handler).join()), ['headers,rewrite,reverse_proxy', 'reverse_proxy', 'headers,rewrite,reverse_proxy', 'static_response']);
    const { pattern } = (routes![1]!.match![0] as { header_regexp: { Cookie: { pattern: string } } }).header_regexp.Cookie;
    const accepts = (cookie: string) => new RegExp(pattern).test(cookie);
    assert.ok(accepts(`theme=dark; vcloudrunner_access_11111111=${'f'.repeat(64)}; x=1`));
    assert.ok(!accepts(`xvcloudrunner_access_11111111=${'f'.repeat(64)}`) && !accepts(`vcloudrunner_access_11111111=${'f'.repeat(64)}0`) && !accepts('vcloudrunner_access_11111111='));
    // The application itself is only behind the route with the cookie.
    assert.equal(text(name).split('abc123:3000').length, 2);
    assert.doesNotMatch(text('local') + text('internal'), /access\/v1/);
  }
});

test('the public listener only knows public applications by their own domain', () => {
  const { servers, text } = render([{ ...app, visibility: 'public' }, { ...app, projectId: 'p2', localHosts: ['other.localhost'], publicHosts: ['other.example.com'], upstream: 'def456:3000' }]);

  assert.match(text('public'), /shop\.example\.com/);
  assert.doesNotMatch(text('public'), /localhost|other\.example\.com|def456|dashboard|api:4000/);
  assert.equal(servers['network-8100'], undefined);
});

test('the dashboard answers only to names of this computer', () => {
  const { servers } = render([app]);
  const hosts = servers.dashboard!.routes.map((route) => (route as { match?: Array<{ host: string[] }> }).match?.[0]?.host);

  assert.deepEqual(hosts, [undefined, ['api.localhost'], ['localhost', '127.0.0.1', '[::1]'], ['localhost', '127.0.0.1', '[::1]'], undefined]);
  assert.match(JSON.stringify(servers.dashboard!.routes.at(-1)), /"status_code":421/);
});

test('a stopped application explains itself, with its name escaped', () => {
  const { text } = render([{ ...app, name: '<script>x</script>', upstream: null }]);

  assert.match(text('local'), /is not running/);
  assert.doesNotMatch(text('local'), /<script>/);
});

test('open connections survive changes to other applications', () => {
  assert.match(render([app]).text('local'), /"stream_close_delay":"12h"/);
});

test('the id only changes with the configuration', () => {
  assert.equal(render([app]).id, render([{ ...app }]).id);
  assert.notEqual(render([app]).id, render([{ ...app, upstream: 'zzz:3000' }]).id);
});

test('an application with local HTTPS is redirected and gets its own certificate', () => {
  const { servers, text } = render([{ ...app, localHttps: true }]);

  assert.match(text('local'), /https:\/\/\{http\.request\.host\}\{http\.request\.uri\}/);
  assert.doesNotMatch(text('local'), /abc123/);
  assert.deepEqual(servers['local-https']?.listen, [':8443']);
  assert.match(text('local-https'), /abc123:3000/);
  assert.equal(render([app]).servers['local-https'], undefined);
});

test('public domains prove which installation they lead to, and only while they are public', () => {
  assert.match(render([{ ...app, visibility: 'public' }]).text('public'), /check-token/);
  assert.doesNotMatch(render([app]).text('public'), /check-token|shop\.example\.com/);
});

test('hosted applications cannot use the proxy to reach the dashboard or private applications', () => {
  const { servers } = render([{ ...app, localHttps: true }]);
  for (const name of ['dashboard', 'local', 'local-https', 'internal']) {
    assert.match(JSON.stringify(servers[name]!.routes[0]), /10\.213\.0\.0\/16.*403/, name);
  }
});

test('requests of the platform need its token and look secure to applications that require it', () => {
  const internal = render([{ ...app, localHttps: true }]).text('internal');
  assert.match(internal, /"X-Vcloudrunner-Internal":\["internal-token"\]/);
  assert.match(internal, /"X-Forwarded-Proto":\["https"\]/);
  assert.match(internal, /"delete":\["X-Vcloudrunner-Internal"\]/);
});
