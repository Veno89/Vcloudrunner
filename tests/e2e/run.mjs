// End-to-end tests against a running installation. They create projects whose names start with
// "e2e", and remove exactly those again, also after a failure.
//
//   node tests/e2e/run.mjs                    all tests
//   node tests/e2e/run.mjs static database    only some of them
//
// Independent tests run side by side. Set DEPLOYMENT_CONCURRENCY=3 in the settings of a test
// installation to let their builds overlap as well.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { Platform, listFiles, request } from './client.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const settingsFile = process.env.VCR_ENV_FILE ?? join(process.env.LOCALAPPDATA ?? join(homedir(), '.vcloudrunner'), process.env.LOCALAPPDATA ? 'Vcloudrunner' : '', 'vcloudrunner.env');
if (!existsSync(settingsFile)) throw new Error(`Settings file not found: ${settingsFile}. Set VCR_ENV_FILE.`);
const settings = Object.fromEntries(readFileSync(settingsFile, 'utf8').split(/\r?\n/).filter((line) => /^[A-Z_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const platform = new Platform({ dashboardPort: Number(settings.VCR_DASHBOARD_PORT), appsPort: Number(settings.VCR_APPS_PORT), helperToken: settings.HOST_AGENT_TOKEN });
const project = (name) => join(here, 'projects', name);
const created = [];
const TEST_FOLDER = 'E:\\e2e backups';

async function deploy(folder, options = {}) {
  const source = await platform.importFolder(project(folder), {}, options.entries);
  assert.equal(source.status, 'ready', JSON.stringify(source.error));
  const result = await platform.launch(source, { ...options, name: `e2e ${options.name ?? folder}` });
  created.push(result.id);
  const [latest] = await platform.waitForDeployment(result.id);
  if (options.expectFailure) return { ...result, latest, source };
  assert.equal(latest.status, 'running', `${latest.errorCode}: ${latest.errorMessage}`);
  return { ...result, latest, source };
}

async function update(id, folder, change, input = {}) {
  const entries = (await listFiles(project(folder))).map(([name, content]) => [name, change(name, content.toString('utf8'))]);
  await platform.importFolder(project(folder), { projectId: id, ...input }, entries);
  return platform.waitForDeployment(id);
}

const tests = {
  async static() {
    const app = await deploy('static-site', { name: 'Räksmörgås å' });
    assert.equal(app.slug, 'e2e-raksmorgas-a');
    assert.match((await platform.open(app.slug)).text, /static version 1/);
    assert.match((await platform.open(app.slug, '/stilar/f%C3%A4rg.css')).text, /teal/);
    assert.equal((await platform.open(app.slug, '/missing')).status, 404);

    // Update while requests keep coming, then go back.
    const answers = new Map();
    let finished = false;
    const traffic = (async () => {
      while (!finished) {
        // Without another attempt, because this counts how many are cut off.
        const status = await platform.open(app.slug, '/', { once: true }).then((answer) => answer.status, (error) => error.code ?? error.message);
        answers.set(status, (answers.get(status) ?? 0) + 1);
      }
    })();
    await update(app.id, 'static-site', (_name, content) => content.replace('version 1', 'version 2'));
    assert.match((await platform.open(app.slug)).text, /static version 2/);
    await platform.api('POST', `/projects/${app.id}/deployments/${app.latest.id}/rollback`);
    await platform.waitForDeployment(app.id);
    finished = true;
    await traffic;
    assert.match((await platform.open(app.slug)).text, /static version 1/);
    // Visitors never see an error. When the proxy takes over a new configuration it can cut off a
    // connection that is being opened at that very moment, so a few of thousands may be repeated.
    const total = [...answers.values()].reduce((sum, count) => sum + count, 0);
    const cut = answers.get('ECONNRESET') ?? 0;
    answers.delete('ECONNRESET');
    assert.deepEqual([...answers.keys()], [200], `answers: ${JSON.stringify([...answers])}`);
    assert.ok(cut / total <= 0.002, `${cut} of ${total} connections were cut off`);
  },

  async vite() {
    const app = await deploy('vite-app', { settings: [{ key: 'VITE_GREETING', from: 'value', value: 'hej från inställningen' }] });
    const page = await platform.open(app.slug);
    const script = /src="(\/assets\/[^"]+)"/.exec(page.text)?.[1];
    assert.ok(script, `the production build has hashed files: ${page.status} ${page.text.slice(0, 300)}`);
    assert.match((await platform.open(app.slug, script)).text, /hej från inställningen/);
  },

  async next() {
    const app = await deploy('next-app', { settings: [
      { key: 'NEXT_PUBLIC_NOTE', from: 'value', value: 'one' }, { key: 'RUNTIME_NOTE', from: 'value', value: 'two' }, { key: 'SESSION_SECRET', from: 'generated' }
    ] });
    assert.match((await platform.open(app.slug)).text.replace(/<!-- -->/g, ''), /next runtime two, public one/);
    assert.deepEqual(JSON.parse((await platform.open(app.slug, '/api/secret')).text), { hasSecret: true });
  },

  async api() {
    const password = 'e2e-very-secret-password';
    const app = await deploy('node-api', { settings: [{ key: 'API_PASSWORD', from: 'value', value: password }] });
    assert.deepEqual(JSON.parse((await platform.open(app.slug)).text), { version: 1, user: 1000 });

    // A crash is repaired without help.
    await platform.open(app.slug, '/crash').catch(() => null);
    let status = 0;
    for (let attempt = 0; attempt < 20 && status !== 200; attempt += 1) {
      status = (await platform.open(app.slug).catch(() => ({ status: 0 }))).status;
      if (status !== 200) await new Promise((done) => setTimeout(done, 500));
    }
    assert.equal(status, 200);

    assert.deepEqual(await platform.api('POST', `/projects/${app.id}/control`, { action: 'stop' }), { services: ['app'] });
    const stopped = await platform.open(app.slug);
    assert.equal(stopped.status, 503);
    assert.match(stopped.text, /is not running/);
    await platform.api('POST', `/projects/${app.id}/control`, { action: 'start' });
    assert.equal((await platform.open(app.slug)).status, 200);
    const { lines } = await platform.api('GET', `/projects/${app.id}/runtime-logs?tail=100`);
    assert.ok(lines.some((line) => line.message.includes('stopping cleanly')), 'the app received the stop signal');
    const overview = await platform.api('GET', `/overview?projectId=${app.id}`);
    assert.ok(overview.projects[0].services[0].runtime.memoryBytes > 1_000_000);
  },

  async slow() {
    // Longer than the regular check of all applications, which must not take it for one that should be stopped.
    const entries = (await listFiles(project('node-api'))).map(([name, content]) => [name, name === 'server.js' ? `await new Promise((done) => setTimeout(done, 33_000));\n${content}` : content]);
    const app = await deploy('node-api', { name: 'slow', entries });
    await platform.api('POST', `/projects/${app.id}/control`, { action: 'stop' });
    assert.deepEqual(await platform.api('POST', `/projects/${app.id}/control`, { action: 'start' }), { services: ['app'] });
    assert.equal((await platform.open(app.slug)).status, 200);
  },

  async websocket() {
    const app = await deploy('websocket-server');
    assert.equal(app.source.analysis.candidates[0].usesWebSockets, true);
    const socket = await openSocket(platform.appsPort, `${app.slug}.localhost`);
    assert.equal(await socket.ask('one'), 'echo one');
    // Deploying something else changes the proxy. Players must not notice.
    await deploy('static-site', { name: 'other' });
    assert.equal(await socket.ask('two'), 'echo two');
    socket.close();
  },

  async database() {
    const app = await deploy('postgres-app', { verifyTls: true });
    await platform.open(app.slug, '/add');
    assert.deepEqual(JSON.parse((await platform.open(app.slug)).text), { visits: 1, ssl: true });
    await update(app.id, 'postgres-app', (_name, content) => content);
    assert.equal(JSON.parse((await platform.open(app.slug)).text).visits, 1, 'data survives an update');
  },

  async apply() {
    const app = await deploy('node-api', { name: 'apply', settings: [{ key: 'API_PASSWORD', from: 'value', value: 'first' }] });
    const waits = async () => (await platform.api('GET', `/overview?projectId=${app.id}`)).projects[0].waitingChanges;
    const messages = async (query = '') => (await platform.api('GET', `/projects/${app.id}/runtime-logs?tail=200${query}`)).lines.map((line) => line.message).join('\n');
    assert.equal(await waits(), 'none');

    // A value that the application reads when it starts needs no new build.
    await platform.api('PUT', `/projects/${app.id}/environment-variables`, { key: 'API_PASSWORD', value: 'second' });
    assert.equal(await waits(), 'restart');
    assert.deepEqual((await platform.api('POST', `/projects/${app.id}/apply`)).services, [{ serviceName: 'app', how: 'restart' }]);
    const [applied] = await platform.waitForDeployment(app.id);
    assert.equal(applied.status, 'running', applied.errorMessage);
    assert.equal(applied.imageTag, app.latest.imageTag, 'the stored version runs with the new value');
    assert.equal(await waits(), 'none');
    assert.match(await messages(), /password is second/);
    // The new version already answers while the one before is still finishing its work.
    await eventually(async () => assert.match(await messages('&previous=true'), /password is first[\s\S]*stopping cleanly/, 'the last messages of the version before'));

    // Another build command does, but not another installation of the packages.
    const { services } = await platform.api('GET', `/projects/${app.id}`);
    await platform.api('PATCH', `/projects/${app.id}`, { services: services.map((service) => ({ ...service, build: { ...service.build, buildCommand: 'echo built' } })) });
    assert.equal(await waits(), 'rebuild');
    await platform.api('POST', `/projects/${app.id}/apply`);
    const [built] = await platform.waitForDeployment(app.id);
    assert.equal(built.status, 'running', built.errorMessage);
    const output = (await platform.api('GET', `/projects/${app.id}/deployments/${built.id}/logs?limit=1000`)).map((line) => line.message);
    const step = output.map((line) => /^#(\d+) \[.*\] RUN .*\/install\.sh/.exec(line)?.[1]).find(Boolean);
    assert.ok(step && output.includes(`#${step} CACHED`), `the installed packages are used again:\n${output.join('\n').slice(0, 3000)}`);
  },

  async password() {
    const app = await deploy('node-api', { name: 'password' });
    const setPassword = (password) => platform.api('PUT', `/projects/${app.id}/access-password`, { password });
    await setPassword('open sesame');
    const { networkPort, accessPasswordHash } = await platform.api('PUT', `/projects/${app.id}/visibility`, { visibility: 'network' });
    assert.equal(accessPasswordHash, undefined, 'the stored password never leaves the platform');
    const visit = (path = '/', options = {}) => request(networkPort, '192.168.1.10', path, { timeout: 5_000, ...options, headers: { accept: 'text/html', ...options.headers } });
    const send = (password) => visit('/.vcloudrunner/sign-in', { method: 'POST', body: `password=${encodeURIComponent(password)}&to=%2F%3Fa%3D1`, headers: { 'content-type': 'application/x-www-form-urlencoded' } });

    await eventually(async () => assert.equal((await visit('/?a=1')).status, 401));
    const page = await visit('/?a=1');
    assert.match(page.text, /<form method="post"[\s\S]*value="\/\?a=1"/);
    assert.doesNotMatch(page.text, /"version"/);
    assert.equal((await visit('/', { headers: { accept: 'application/json' } })).status, 401);
    assert.equal((await visit('/', { method: 'POST' })).status, 401);
    assert.equal((await send('wrong')).status, 401);
    const welcome = await send('open sesame');
    assert.deepEqual([welcome.status, welcome.headers.location], [303, '/?a=1']);
    const cookie = welcome.headers['set-cookie'][0].split(';')[0];
    assert.match((await visit('/', { headers: { cookie: `theme=dark; ${cookie}` } })).text, /"version":1/);
    assert.equal((await visit('/', { headers: { cookie: `${cookie}0` } })).status, 401);
    assert.equal((await platform.open(app.slug)).status, 200, 'this computer needs no password');

    // Another password signs everybody out, and without one the way is free again.
    await setPassword('another one');
    await eventually(async () => assert.equal((await visit('/', { headers: { cookie } })).status, 401));
    await setPassword(null);
    await eventually(async () => assert.equal((await visit()).status, 200));
  },

  async files() {
    const app = await deploy('storage-app', { name: 'files' });
    await platform.open(app.slug, '/write');
    const { services: [service] } = await platform.api('GET', `/projects/${app.id}`);
    const folder = (path) => `service=${service.name}&volume=${service.volumes[0].name}&path=${encodeURIComponent(path)}`;
    const raw = (method, path, body) => request(platform.dashboardPort, 'api.localhost', `/v1/projects/${app.id}/files${path}`, { method, body, headers: { authorization: `Bearer ${platform.token}`, ...(body ? { 'content-type': 'application/octet-stream' } : {}) } });

    const { entries } = await platform.api('GET', `/projects/${app.id}/files?${folder('')}`);
    assert.deepEqual(entries.map((entry) => [entry.name, entry.type, entry.bytes]), [['notes.txt', 'file', 1]]);
    assert.equal((await raw('GET', `/content?${folder('notes.txt')}`)).text, 'x');
    assert.equal((await raw('PUT', `/content?${folder('')}&name=notes.txt`, 'from outside')).status, 200);
    assert.equal((await platform.open(app.slug)).text, 'from outside');
    await platform.open(app.slug, '/write');
    assert.equal((await platform.open(app.slug)).text, 'from outsidex', 'the file belongs to the application');
    assert.equal((await raw('GET', `?${folder('../../etc')}`)).status, 404);
  },

  async data() {
    const app = await deploy('postgres-app', { name: 'data' });
    const visits = async () => JSON.parse((await platform.open(app.slug)).text).visits;
    await platform.open(app.slug, '/add');
    const [{ id }] = await platform.api('GET', `/projects/${app.id}/databases`);
    const content = (method, body) => request(platform.dashboardPort, 'api.localhost', `/v1/projects/${app.id}/databases/${id}/content`, { method, body, headers: { authorization: `Bearer ${platform.token}`, ...(body ? { 'content-type': 'application/octet-stream' } : {}) } });
    const fill = async (body) => {
      assert.equal((await content('PUT', body)).status, 202);
      return eventually(async () => { const state = await platform.api('GET', `/projects/${app.id}/databases/${id}/fill`); assert.ok(state.finishedAt, state.step); return state; }, 180);
    };

    const copy = await content('GET');
    assert.equal(copy.status, 200);
    assert.match(copy.text, /CREATE TABLE public\.visits/);
    await platform.open(app.slug, '/add');
    assert.equal(await visits(), 2);

    const refused = await fill('create table visits2 (id int);\ncommit;\ncreate tabel x;');
    assert.deepEqual([refused.step, refused.message], ['failed', 'Line 3 of the file: syntax error at or near "tabel"']);
    assert.equal(await visits(), 2, 'a file with a mistake changes nothing');
    assert.deepEqual((await fill(copy.text)).step, 'done');
    await eventually(async () => assert.equal(await visits(), 1, 'the contents of the copy'));
    await platform.open(app.slug, '/add');
    assert.equal(await visits(), 2, 'the application can write');

    // Database programs only get through while that is switched on. The server answers S or N to this question.
    const ask = () => new Promise((resolve) => {
      const socket = connect(Number(settings.VCR_DATABASE_PORT), '127.0.0.1', () => socket.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
      socket.setTimeout(10_000, () => socket.destroy());
      socket.once('data', (answer) => { resolve(answer.toString()); socket.destroy(); }).on('error', () => undefined).once('close', () => resolve('closed'));
    });
    assert.equal(await ask(), 'closed');
    await platform.api('PUT', '/platform/database-access', { open: true });
    assert.match(await ask(), /^[SN]$/);
    await platform.api('PUT', '/platform/database-access', { open: false });
    assert.equal(await ask(), 'closed');
  },

  async repository() {
    // Looks into a repository without creating anything. This one has no application in it.
    const analysis = await platform.api('POST', '/source-analysis', { repositoryUrl: 'https://github.com/octocat/Hello-World', branch: 'master' });
    assert.deepEqual([analysis.suggestedName, analysis.candidates], ['Hello-World', []]);
    await assert.rejects(platform.api('POST', '/source-analysis', { repositoryUrl: 'https://github.com/octocat/Hello-World', branch: 'no-such-branch' }), /branch "no-such-branch" does not exist/);
  },

  async python() {
    const app = await deploy('python-app', { settings: [{ key: 'GREETING', from: 'value', value: 'hej' }] });
    assert.deepEqual(JSON.parse((await platform.open(app.slug)).text), { python: true, greeting: 'hej' });
  },

  async redis() {
    const app = await deploy('redis-app');
    await platform.open(app.slug, '/add');
    assert.equal((await platform.open(app.slug)).text, '1');
    const before = (await platform.deployments(app.id)).find((item) => item.serviceName === 'redis');
    await update(app.id, 'redis-app', (_name, content) => content);
    assert.equal((await platform.open(app.slug)).text, '1', 'the counter survives an update');
    const redis = (await platform.deployments(app.id)).filter((item) => item.serviceName === 'redis');
    assert.deepEqual([redis.length, redis[0].id, redis[0].status], [1, before.id, 'running'], 'an update of the project leaves Redis running');

    // The same for a project that gets Redis later. A second one is refused.
    const other = await deploy('node-api', { name: 'later redis' });
    await platform.api('POST', `/projects/${other.id}/redis`, {});
    assert.ok((await platform.waitForDeployment(other.id)).some((item) => item.serviceName === 'redis' && item.status === 'running'));
    await assert.rejects(platform.api('POST', `/projects/${other.id}/redis`, {}), { code: 'REDIS_ALREADY_EXISTS' });
  },

  async services() {
    const source = await platform.importFolder(project('multi-service'));
    assert.deepEqual(source.analysis.candidates.map((candidate) => candidate.root), ['api', 'web']);
    const app = await platform.launch(source, { name: 'e2e multi', publicIndex: 1, settings: [{ key: 'API_ADDRESS', from: 'value', value: 'http://svc-e2e-multi-api:3000/' }] });
    created.push(app.id);
    const list = await platform.waitForDeployment(app.id);
    assert.deepEqual(list.map((item) => item.status), ['running', 'running']);
    assert.deepEqual(JSON.parse((await platform.open(app.slug)).text), { fromApi: 'internal answer' });
  },

  async removed() {
    const source = await platform.importFolder(project('multi-service'));
    const app = await platform.launch(source, { name: 'e2e removed', settings: [{ key: 'API_ADDRESS', from: 'value', value: 'http://svc-e2e-removed-api:3000/' }] });
    created.push(app.id);
    assert.deepEqual((await platform.waitForDeployment(app.id)).map((item) => item.status), ['running', 'running']);
    const { services } = await platform.api('GET', `/projects/${app.id}`);
    const kept = services.filter((service) => service.exposure === 'public');
    const running = () => execFileSync('docker', ['ps', '--filter', `label=vcloudrunner.project-id=${app.id}`, '--format', '{{.Label "vcloudrunner.service"}}'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();
    assert.deepEqual(running(), ['api', 'web']);

    // A service that the configuration no longer has runs until the next update, and Stop reaches it.
    await platform.api('PATCH', `/projects/${app.id}`, { services: kept });
    assert.deepEqual((await platform.api('POST', `/projects/${app.id}/control`, { action: 'stop' })).services.sort(), ['api', 'web']);
    assert.deepEqual(running(), []);
    await update(app.id, 'multi-service', (_name, content) => content);
    await eventually(async () => assert.deepEqual(running(), ['api']));
    // It is stopped first and deleted right after that.
    const all = () => execFileSync('docker', ['ps', '--all', '--quiet', '--filter', `label=vcloudrunner.project-id=${app.id}`], { encoding: 'utf8' }).trim().split('\n');
    await eventually(async () => assert.equal(all().length, 1, 'the container of the removed service is gone'));
  },

  async storage() {
    const app = await deploy('storage-app');
    await platform.open(app.slug, '/write');
    await update(app.id, 'storage-app', (_name, content) => content);
    await platform.open(app.slug, '/write');
    assert.equal((await platform.open(app.slug)).text, 'xx', 'files survive an update');

    // The old version pauses for an update, and has to come back when the new one fails.
    const [latest] = await update(app.id, 'storage-app', (name, content) => (name === 'index.js' ? 'process.exit(3)' : content));
    assert.equal(latest.status, 'failed');
    assert.equal((await platform.open(app.slug)).text, 'xx');
  },

  async failure() {
    const broken = await deploy('broken-app', { expectFailure: true });
    assert.equal(broken.latest.status, 'failed');
    assert.equal(broken.latest.errorCode, 'DEPLOYMENT_NOT_READY');
    const logs = await platform.api('GET', `/projects/${broken.id}/deployments/${broken.latest.id}/logs?limit=100&latest=true`);
    assert.ok(logs.some((line) => line.message.includes('PAYMENT_KEY is required')), 'the reason is shown');

    const app = await deploy('node-api', { name: 'survivor' });
    const [latest] = await update(app.id, 'node-api', (name, content) => (name === 'server.js' ? 'throw new Error("broken update")' : content));
    assert.equal(latest.status, 'failed');
    assert.equal((await platform.open(app.slug)).status, 200, 'the previous version keeps running');
  },

  async memory() {
    // The hungry application is stopped by its own limit. Its neighbour does not notice.
    const neighbour = await deploy('node-api', { name: 'neighbour' });
    const hungry = await deploy('node-api', { name: 'hungry', settings: [{ key: 'NODE_OPTIONS', from: 'value', value: '--max-old-space-size=4096' }] });
    await update(hungry.id, 'node-api', (name, content) => (name === 'server.js' ? `${content}\nconst kept = [];\napp.get('/eat', () => { for (;;) kept.push(Buffer.alloc(50_000_000, 1)); });\n` : content));
    await platform.open(hungry.slug, '/eat').catch(() => null);
    assert.equal((await platform.open(neighbour.slug)).status, 200);
    await eventually(async () => assert.equal((await platform.open(hungry.slug)).status, 200));
    const { projects } = await platform.api('GET', `/overview?projectId=${hungry.id}`);
    assert.ok(projects[0].services[0].runtime.restartCount >= 1);

    const [latest] = await update(hungry.id, 'node-api', (name, content) => (name === 'server.js' ? 'const kept = []; for (;;) kept.push(Buffer.alloc(50_000_000, 1));' : content));
    assert.equal(latest.errorCode, 'DEPLOYMENT_OUT_OF_MEMORY');
    assert.equal((await platform.open(hungry.slug)).status, 200, 'the version before still runs');
  },

  async housekeeping() {
    const app = await deploy('storage-app', { name: 'Housekeeping å' });
    await platform.open(app.slug, '/write');
    await assert.rejects(platform.api('DELETE', '/platform/leftover-files/vcloudrunner-data-unknown'), { status: 404 });
    const before = await platform.api('GET', '/platform/storage');
    const own = before.files.find((file) => file.projectId === app.id);
    assert.equal(own.projectExists, true);
    assert.ok(before.versions.bytes > 0);
    await assert.rejects(platform.api('DELETE', `/platform/leftover-files/${own.volume}`), { code: 'FILES_IN_USE' });

    // Deleting a project keeps its files unless a person asks for more.
    await platform.api('DELETE', `/projects/${app.id}`);
    created.splice(created.indexOf(app.id), 1);
    await platform.api('POST', '/platform/storage/cleanup');
    const kept = (await platform.api('GET', '/platform/storage')).files.find((file) => file.volume === own.volume);
    assert.deepEqual([kept.projectExists, kept.projectName], [false, 'e2e Housekeeping å']);
    await platform.api('DELETE', `/platform/leftover-files/${own.volume}`);
    assert.ok(!(await platform.api('GET', '/platform/storage')).files.some((file) => file.volume === own.volume));
  },

  async interruptions() {
    const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' });
    const app = await deploy('node-api', { name: 'interrupted' });
    // The deployment service disappears in the middle of a build, as in a power cut.
    const pending = update(app.id, 'node-api', (name, content) => (name === 'server.js' ? content.replace('version: 1', 'version: 2') : content));
    await eventually(async () => assert.equal((await platform.deployments(app.id))[0].status, 'building'));
    docker('restart', '--time', '0', 'vcloudrunner-worker-1');
    assert.equal((await platform.open(app.slug)).status, 200, 'the application does not depend on it');
    const [latest] = await pending;
    assert.equal(latest.status, 'running', `${latest.errorCode}: ${latest.errorMessage}`);
    assert.equal(JSON.parse((await platform.open(app.slug)).text).version, 2);

    // The proxy loses its memory, and the database restarts. Afterwards the network of any project
    // can go away without touching the others.
    const other = await deploy('static-site', { name: 'interrupted neighbour' });
    docker('restart', '--time', '1', 'vcloudrunner-caddy-1', 'vcloudrunner-postgres-1', 'vcloudrunner-redis-1');
    await eventually(async () => assert.equal((await platform.open(app.slug)).status, 200), 60);
    await eventually(async () => assert.equal((await platform.api('GET', `/overview?projectId=${app.id}`)).projects.length, 1), 60);
    await eventually(() => platform.api('DELETE', `/projects/${other.id}?deleteData=true`), 60);
    created.splice(created.indexOf(other.id), 1);
    assert.equal((await platform.open(app.slug)).status, 200, 'other projects do not depend on it');
  },

  async backups() {
    const { folderPath } = (await platform.api('GET', '/backups')).settings;
    assert.ok(folderPath === null || folderPath === TEST_FOLDER, 'this installation has a real backup folder, which the test would replace. Use a test installation.');
    await platform.api('DELETE', '/backups/folder');
    const [shop, notes] = [await deploy('postgres-app', { name: 'backup shop', settings: [{ key: 'PUBLIC_URL', from: 'app-url' }] }), await deploy('storage-app', { name: 'backup notes' })];
    await platform.open(shop.slug, '/add');
    await platform.open(notes.slug, '/write');

    const { id } = await platform.api('POST', '/backups', { projectIds: [shop.id, notes.id] });
    const backup = await platform.waitForBackup(id);
    try {
      assert.equal(backup.status, 'ready', backup.errorMessage);
      assert.deepEqual([backup.checked.databases.map((database) => database.tables), backup.checked.files], [[1], 1]);

      // Changes after the backup stay in the original and are missing in the copies.
      await platform.open(shop.slug, '/add');
      await platform.open(notes.slug, '/write');
      const restored = [];
      for (const [original, name] of [[shop, 'e2e backup shop copy'], [notes, 'e2e backup notes copy']]) {
        const { restoreId, projectId } = await platform.api('POST', `/backups/${id}/restore`, { projectId: original.id, name });
        created.push(projectId);
        const restore = await platform.waitForRestore(restoreId);
        assert.equal(restore.status, 'done', restore.errorMessage);
        const [latest] = await platform.waitForDeployment(projectId);
        assert.equal(latest.status, 'running', latest.errorMessage);
        restored.push(projectId);
      }
      assert.equal(JSON.parse((await platform.open('e2e-backup-shop-copy')).text).visits, 1);
      assert.equal(JSON.parse((await platform.open(shop.slug)).text).visits, 2);
      assert.equal((await platform.open('e2e-backup-notes-copy')).text, 'x');
      assert.equal((await platform.open(notes.slug)).text, 'xx');
      const settings = await platform.api('GET', `/projects/${restored[0]}/environment-variables`);
      assert.match(settings.find((setting) => setting.key === 'PUBLIC_URL').value, /\/\/e2e-backup-shop-copy\.localhost/);
      // The copy owns its table, so the next migration of the project works as well.
      await platform.open('e2e-backup-shop-copy', '/add');
      assert.equal(JSON.parse((await platform.open('e2e-backup-shop-copy')).text).visits, 2);

      // A copy in a folder of the person, and back again as if it came from elsewhere.
      await platform.helperTask('choose-backup-folder', () => platform.api('POST', '/backups/folder'), async (task) => {
        await platform.helper('POST', `/backup-tasks/${task.id}/folder`, JSON.stringify({ folderId: 'c'.repeat(32), path: TEST_FOLDER }));
        await platform.helper('POST', `/backup-tasks/${task.id}/result`, '{"status":"done"}');
      });
      let file;
      await platform.helperTask('save-backup', async () => undefined, async (task) => {
        assert.equal(task.name, backup.fileName);
        file = await platform.download(`/agent/v1/backup-tasks/${task.id}/content`);
        assert.equal(file.length, Number(task.size));
        await platform.helper('POST', `/backup-tasks/${task.id}/result`, '{"status":"done"}');
      });
      assert.equal((await platform.waitForBackup(id)).copyStatus, 'copied');
      await platform.api('DELETE', '/backups/folder');

      let importedId;
      await platform.helperTask('open-backup', async () => { importedId = (await platform.api('POST', '/backups/import')).id; }, async (task) => {
        await platform.helper('PUT', `/backup-tasks/${task.id}/content`, file, 'application/octet-stream');
        await platform.helper('POST', `/backup-tasks/${task.id}/result`, '{"status":"done"}');
      });
      await eventually(async () => assert.equal((await platform.api('GET', '/backups')).backups.find((item) => item.id === importedId).status, 'ready'));
      await platform.api('DELETE', `/backups/${importedId}`);
    } finally {
      await platform.api('DELETE', `/backups/${id}`);
    }
  },

  async access() {
    const app = await deploy('node-api', { name: 'access' });
    const visibility = (value) => platform.api('PUT', `/projects/${app.id}/visibility`, { visibility: value });
    const fromTunnel = (host, path = '/') => {
      // What a visitor gets who arrives through the tunnel, which can only reach this listener.
      try {
        return execFileSync('docker', ['exec', 'vcloudrunner-caddy-1', 'wget', '-qO-', '--header', `Host: ${host}`, `http://127.0.0.1:8081${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return null;
      }
    };
    const answers = (port) => request(port, '192.168.1.10', '/', { timeout: 3_000 }).then((response) => response.status, () => 'closed');

    const { networkPort } = await visibility('network');
    await eventually(async () => assert.equal(await answers(networkPort), 200));
    await visibility('local');
    await eventually(async () => assert.notEqual(await answers(networkPort), 200));

    await platform.api('POST', `/projects/${app.id}/domains`, { host: 'e2e.example.com' });
    assert.equal(fromTunnel('e2e.example.com'), null, 'a domain alone publishes nothing');
    await visibility('public');
    await eventually(async () => assert.match(fromTunnel('e2e.example.com') ?? '', /version/));
    assert.match(fromTunnel('e2e.example.com', '/.well-known/vcloudrunner-check'), /^[0-9a-f]{32}$/);
    for (const host of ['localhost', 'api.localhost', `${app.slug}.localhost`, 'other.example.com']) {
      assert.equal(fromTunnel(host), null, `${host} must not be reachable from the internet`);
    }
    await visibility('local');
    await eventually(async () => assert.equal(fromTunnel('e2e.example.com'), null));
  },

  async isolation() {
    const victim = await deploy('static-site', { name: 'private app' });
    const app = await deploy('node-api', { name: 'curious' });
    const probe = async (url, host = 'localhost') => (await platform.open(app.slug, `/probe?url=${encodeURIComponent(url)}&host=${host}`)).text;
    // The proxy is a neighbour of every application, so it has to refuse to be a way around.
    for (const [url, host] of [
      ['http://vcloudrunner-caddy-1:8000/', 'localhost'], ['http://vcloudrunner-caddy-1:8000/health', 'api.localhost'], ['http://vcloudrunner-caddy-1:8000/agent/v1/poll', 'localhost'],
      ['http://vcloudrunner-caddy-1:8080/', `${victim.slug}.localhost`], ['http://vcloudrunner-caddy-1:8082/', `${victim.slug}.localhost`]
    ]) {
      assert.equal(await probe(url, host), '403', `${url} as ${host}`);
    }
    for (const url of ['http://postgres:5432', 'http://redis:6379', 'http://api:4000/health', 'http://worker:4100', 'http://dashboard:3001', 'http://vcloudrunner-api-1:4000/health', 'http://vcloudrunner-worker-1:4100', 'http://vcloudrunner-postgres-1:5432', 'http://cloudflared:2000/ready']) {
      assert.match(await probe(url), /ENOTFOUND|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|Timeout|UND_ERR/, url);
    }
    assert.equal((await platform.open(victim.slug)).status, 200, 'visitors are not affected');
  },

  async home() {
    const app = await deploy('node-api', { name: 'home' });
    const other = await deploy('node-api', { name: 'home other' });
    const probe = async (url, { slug } = app) => (await platform.open(slug, `/probe?url=${encodeURIComponent(url)}`)).text;
    const allow = (allowed) => platform.api('PUT', `/projects/${app.id}/home-devices`, { allowed });
    // This program stands for a device at home: it answers under the address of the computer.
    const device = createServer((_request, response) => response.end('files')).listen(0, '0.0.0.0');
    await new Promise((done) => device.once('listening', done));
    const address = Object.entries(networkInterfaces()).filter(([name]) => !/^(br-|docker|veth)/.test(name)).flatMap(([, items]) => items).find((item) => item.family === 'IPv4' && !item.internal).address;
    const url = `http://${address}:${device.address().port}/`;
    try {
      assert.equal((await platform.api('GET', '/overview')).system.access.wall, true);
      assert.match(await probe(url), /EHOSTUNREACH|EACCES|ECONNREFUSED/);
      assert.match(await probe('https://registry.npmjs.org/'), /^[2-4]\d\d$/, 'the internet stays open');

      await allow(true);
      assert.equal(await probe(url), '200');
      assert.match(await probe(url, other), /EHOSTUNREACH|EACCES|ECONNREFUSED/, 'only the project that was allowed');
      await allow(false);
      // The connection of the request before is still open, and ends as well.
      assert.match(await probe(url), /EHOSTUNREACH|EACCES|ECONNREFUSED|ECONNRESET|UND_ERR_SOCKET/);
      assert.match(await probe(url), /EHOSTUNREACH|EACCES|ECONNREFUSED/);
    } finally {
      device.close();
    }
  },

  async visitors() {
    const app = await deploy('node-api', { name: 'visitors' });
    await platform.api('POST', `/projects/${app.id}/domains`, { host: 'e2e-visitors.example.com' });
    await platform.api('PUT', `/projects/${app.id}/visibility`, { visibility: 'public' });
    // The tunnel stands in the network of the platform, as the API does. Cloudflare says who the visitor is.
    const visit = (path, headers = {}, body = '') => JSON.parse(execFileSync('docker', ['exec', 'vcloudrunner-api-1', 'node', '-e', `
      const request = require('http').request({ host: 'caddy', port: 8081, path: ${JSON.stringify(path)}, method: ${JSON.stringify(body ? 'POST' : 'GET')}, headers: ${JSON.stringify({ host: 'e2e-visitors.example.com', 'x-forwarded-proto': 'https', ...headers })} }, (response) => {
        let text = ''; response.on('data', (part) => { text += part; }).on('end', () => console.log(JSON.stringify({ status: response.statusCode, text }))); });
      request.end(${JSON.stringify(body)});`], { encoding: 'utf8' }));
    await eventually(async () => assert.equal(visit('/who').status, 200));
    assert.deepEqual(JSON.parse(visit('/who', { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'evil.example.com' }).text), { address: '203.0.113.7', name: 'e2e-visitors.example.com', scheme: 'https' });

    // An application that pretends to be the tunnel is refused.
    assert.equal((await platform.open(app.slug, `/probe?url=${encodeURIComponent('http://vcloudrunner-caddy-1:8081/who')}&host=e2e-visitors.example.com`)).text, '403');

    // Somebody who guesses is stopped, and everybody else can still sign in.
    await platform.api('PUT', `/projects/${app.id}/access-password`, { password: 'open sesame' });
    await eventually(async () => assert.equal(visit('/').status, 401));
    const signIn = (address, password) => visit('/.vcloudrunner/sign-in', { 'cf-connecting-ip': address, 'content-type': 'application/x-www-form-urlencoded' }, `password=${encodeURIComponent(password)}`).status;
    const guesses = Array.from({ length: 11 }, () => signIn('203.0.113.7', 'wrong'));
    assert.deepEqual(guesses, [...Array(10).fill(401), 429]);
    assert.equal(signIn('203.0.113.7', 'open sesame'), 429);
    assert.equal(signIn('203.0.113.8', 'open sesame'), 303);
  },

  async schedules() {
    const app = await deploy('node-api', { name: 'scheduled', settings: [{ key: 'CRON_SECRET', from: 'generated' }] });
    const input = { name: 'Reminders', path: '/api/cron', method: 'POST', secretSetting: 'CRON_SECRET', intervalMinutes: 1, frequency: null, weekday: 1, time: null, timeZone: 'Europe/Stockholm', enabled: true };
    await assert.rejects(platform.api('POST', `/projects/${app.id}/schedules`, { ...input, path: 'http://evil.example.com/' }), { code: 'VALIDATION_ERROR' });
    await assert.rejects(platform.api('POST', `/projects/${app.id}/schedules`, { ...input, path: '//evil.example.com/' }), { code: 'VALIDATION_ERROR' });
    const schedule = await platform.api('POST', `/projects/${app.id}/schedules`, input);
    const ran = await platform.api('POST', `/projects/${app.id}/schedules/${schedule.id}/run`);
    assert.deepEqual([ran.lastStatus, ran.lastError], [200, null]);
    assert.equal((await platform.open(app.slug, '/scheduled')).text, 'POST http clean');
    await platform.api('PUT', `/projects/${app.id}/schedules/${schedule.id}`, { ...input, secretSetting: null });
    assert.equal((await platform.api('POST', `/projects/${app.id}/schedules/${schedule.id}/run`)).lastStatus, 401);

    await platform.api('POST', `/projects/${app.id}/control`, { action: 'stop' });
    assert.equal((await platform.api('POST', `/projects/${app.id}/schedules/${schedule.id}/run`)).lastError, 'The application was not running');
    await assert.rejects(platform.api('PUT', `/projects/${app.id}/auto-deploy`, { enabled: true }), { code: 'AUTOMATION_NOT_POSSIBLE' });
  },

  async missing() {
    const app = await deploy('storage-app', { name: 'missing' });
    await platform.open(app.slug, '/write');
    const removeContainer = () => execFileSync('docker', ['rm', '--force', execFileSync('docker', ['ps', '--all', '--quiet', '--filter', `label=vcloudrunner.project-id=${app.id}`], { encoding: 'utf8' }).trim()]);
    // Somebody deletes the container in Docker Desktop.
    removeContainer();
    await eventually(async () => assert.equal((await platform.open(app.slug)).text, 'x'), 90);
    assert.equal((await platform.deployments(app.id))[0].status, 'running');

    // A stopped application stays stopped, and starts from its stored version when a person wants it.
    await platform.api('POST', `/projects/${app.id}/control`, { action: 'stop' });
    removeContainer();
    assert.deepEqual(await platform.api('POST', `/projects/${app.id}/control`, { action: 'start' }), { services: ['app'] });
    await eventually(async () => assert.equal((await platform.open(app.slug)).text, 'x'), 60);
  },

  async refusals() {
    await assert.rejects(platform.api('POST', '/auth/register', { name: 'x', email: 'other@example.com', password: 'long enough password' }), { code: 'REGISTRATION_CLOSED' });
    assert.equal((await request(platform.dashboardPort, 'evil.example.com')).status, 421);
    assert.equal((await request(platform.dashboardPort, 'localhost', '/agent/v1/poll', { method: 'POST', headers: { authorization: 'Bearer wrong' } })).status, 401);
    const unsafe = await platform.importFolder(project('static-site'), {}, [['../../etc/evil', 'x']]);
    assert.equal(unsafe.error.code, 'SNAPSHOT_INVALID');
    const secrets = await platform.importFolder(project('static-site'), {}, [['index.html', 'x'], ['.env', 'TOKEN=abc'], ['key.pem', 'x']]);
    assert.deepEqual([secrets.fileCount, secrets.report.privateFiles], [1, ['.env', 'key.pem']]);
  }
};

async function eventually(check, seconds = 30) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await check();
    } catch (error) {
      if (attempt >= seconds * 2) throw error;
      await new Promise((done) => setTimeout(done, 500));
    }
  }
}

/** A WebSocket client that can choose the host name, which the built-in one cannot. */
async function openSocket(port, host) {
  const { WebSocket } = await import('ws');
  const socket = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { host } });
  await new Promise((resolve, reject) => { socket.on('open', resolve); socket.on('error', reject); });
  return {
    ask: (message) => new Promise((resolve, reject) => {
      if (socket.readyState !== WebSocket.OPEN) reject(new Error('the connection was closed'));
      socket.once('message', (data) => resolve(data.toString()));
      socket.send(message);
    }),
    close: () => socket.close()
  };
}

/** These restart parts of the platform, or clean up what others may be about to use. */
const ALONE = new Set(['interruptions', 'housekeeping', 'data', 'backups']);
const selected = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(tests);
let failures = 0;

await platform.signIn(process.env.VCR_EMAIL ?? 'e2e@example.com', process.env.VCR_PASSWORD ?? 'e2e-test-password');
// An earlier run may have been interrupted before it could clean up.
for (const { id, name } of (await platform.api('GET', '/overview')).projects) {
  if (name.startsWith('e2e ')) await platform.api('DELETE', `/projects/${id}?deleteData=true`);
}
try {
  const run = async (name) => {
    const started = Date.now();
    try {
      if (!tests[name]) throw new Error('there is no such test');
      await tests[name]();
      console.log(`ok    ${name} (${Math.round((Date.now() - started) / 1000)} s)`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL  ${name} (${Math.round((Date.now() - started) / 1000)} s): ${error.stack}`);
      // GitHub shows this beside the result, where nobody has to open the log.
      if (process.env.GITHUB_ACTIONS) console.log(`::error::${name}: ${String(error.stack).slice(0, 1_500).replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', '%0A')}`);
    }
  };
  const waiting = selected.filter((name) => !ALONE.has(name));
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let name = waiting.shift(); name; name = waiting.shift()) await run(name);
  }));
  for (const name of selected.filter((item) => ALONE.has(item))) await run(name);
} finally {
  for (const id of created) {
    await platform.api('DELETE', `/projects/${id}?deleteData=true`).catch((error) => console.log(`could not remove ${id}: ${error.message}`));
  }
}
process.exit(failures > 0 ? 1 : 0);
