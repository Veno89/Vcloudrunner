import assert from 'node:assert/strict';
import test from 'node:test';

import { analyzeProject } from './analyze.js';
import { generateDockerfile } from './dockerfile.js';
import { mapProjectFiles } from './project-files.js';
import { resolveNodeVersion } from './versions.js';

const json = (value: object) => JSON.stringify(value);
const analyze = (files: Record<string, string>) => analyzeProject(mapProjectFiles(files), { folderName: 'Mitt projekt' });
const recommended = async (files: Record<string, string>) => {
  const analysis = await analyze(files);
  return analysis.candidates.filter((candidate) => analysis.recommended.includes(candidate.id));
};

test('a plain website needs no build', async () => {
  const analysis = await analyze({ 'index.html': '<h1>', 'style.css': '' });
  assert.equal(analysis.suggestedName, 'Mitt projekt');
  assert.equal(analysis.readiness, 'ready');
  assert.deepEqual(analysis.candidates[0]!.build, { kind: 'static', framework: 'HTML', outputDirectory: '.' });
});

test('a Vite and React app becomes a static site with page fallback', async () => {
  const [app] = await recommended({
    'package.json': json({ scripts: { dev: 'vite', build: 'tsc && vite build' }, dependencies: { react: '19' }, devDependencies: { vite: '7' } }),
    'package-lock.json': '{}', 'index.html': '', 'vite.config.ts': "export default { build: { outDir: 'public_html' } }", '.nvmrc': 'v22.4\n'
  });
  assert.equal(app!.label, 'React website (Vite)');
  assert.deepEqual(app!.build, {
    kind: 'static', framework: 'Vite', runtimeVersion: '22.4', packageManager: 'npm', installCommand: 'npm ci --include=dev',
    buildCommand: 'npm run build', outputDirectory: 'public_html', spaFallback: true
  });
});

test('Next.js uses its production server, and a static export does not need one', async () => {
  const base = { 'package.json': json({ scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '16', react: '19' } }) };
  const [server] = await recommended(base);
  assert.equal(server!.build.startCommand, 'next start');
  const [exported] = await recommended({ ...base, 'next.config.ts': "export default { output: 'export' }" });
  assert.equal(exported!.build.kind, 'static');
  const [standalone] = await recommended({ ...base, 'next.config.js': "module.exports = { output: 'standalone' }" });
  assert.equal(standalone!.build.startCommand, 'node .next/standalone/server.js');
});

test('an API server is recognised with its own port', async () => {
  const [app] = await recommended({
    'package.json': json({ scripts: { start: 'node src/server.js', dev: 'nodemon src/server.js' }, dependencies: { express: '5', ws: '8' } }),
    'src/server.js': 'app.listen(8080)', 'pnpm-lock.yaml': ''
  });
  assert.equal(app!.label, 'Express server');
  assert.equal(app!.port, 8080);
  assert.equal(app!.usesWebSockets, true);
  assert.equal(app!.build.startCommand, 'node src/server.js');
});

test('development servers are never used for hosting', async () => {
  const [app] = await recommended({ 'package.json': json({ scripts: { start: 'vite', build: 'vite build' }, devDependencies: { vite: '7' } }), 'index.html': '' });
  assert.equal(app!.build.kind, 'static');
  const analysis = await analyze({ 'package.json': json({ scripts: { start: 'nodemon index.js' }, dependencies: { express: '4' } }), 'index.js': 'app.listen(process.env.PORT)' });
  assert.equal(analysis.candidates[0]?.build.startCommand, 'node index.js');
});

test('a queue consumer is a background worker', async () => {
  const [app] = await recommended({ 'package.json': json({ scripts: { start: 'node worker.js' }, dependencies: { bullmq: '5' } }), 'worker.js': 'new Worker()' });
  assert.equal(app!.kind, 'worker');
});

test('Prisma, secrets and addresses are prepared', async () => {
  const analysis = await analyze({
    'package.json': json({ scripts: { build: 'next build', start: 'next start' }, dependencies: { next: '15', '@prisma/client': '6', prisma: '6' } }),
    'prisma/schema.prisma': 'datasource db {\n provider = "postgresql"\n url = env("DATABASE_URL")\n}',
    'prisma/migrations/1/migration.sql': '',
    '.env.example': [
      '# Database', 'DATABASE_URL="postgresql://localhost/x"', '', 'JWT_SECRET=change-me', 'NEXT_PUBLIC_APP_URL=http://localhost:3000',
      '# Required when billing is on', 'BILLING_KEY=', '# Required.', 'MAIL_FROM=', '# OPTIONAL_THING=1', 'UPLOAD_DIR=./storage/uploads', 'NODE_ENV=development'
    ].join('\n')
  });
  const app = analysis.candidates[0]!;
  assert.equal(app.build.buildCommand, 'npx prisma generate && npm run build');
  assert.equal(app.build.releaseCommand, 'npx prisma migrate deploy');
  assert.deepEqual(app.build.systemPackages, ['openssl', 'ca-certificates']);
  assert.deepEqual(app.volumes, [{ name: 'uploads', mountPath: '/app/storage/uploads' }]);
  assert.deepEqual(analysis.database, { required: true, reason: 'Prisma is set up for PostgreSQL', envKey: 'DATABASE_URL', verifyTls: false });
  assert.deepEqual(analysis.env.map((item) => [item.key, item.required, item.suggestion ?? null]), [
    ['DATABASE_URL', true, 'database-url'], ['JWT_SECRET', true, 'generate-secret'], ['NEXT_PUBLIC_APP_URL', true, 'app-url'],
    ['BILLING_KEY', false, null], ['MAIL_FROM', true, null], ['OPTIONAL_THING', false, null], ['UPLOAD_DIR', false, null]
  ]);
  assert.equal(analysis.env.find((item) => item.key === 'JWT_SECRET')?.example, undefined);
  assert.equal(analysis.readiness, 'needs-configuration');
});

test('a game client next to a server with several Docker stages needs a decision', async () => {
  const analysis = await analyze({
    'package.json': json({ scripts: { build: 'vite build', server: 'node dist-ssr/main.js' }, dependencies: { phaser: '4', ws: '8' }, devDependencies: { vite: '7' } }),
    'index.html': '', 'compose.yaml': 'services:\n  db:\n    image: postgres:18@sha256:1\n  api:\n    build: .\n',
    Dockerfile: 'FROM node AS build\nRUN x\nFROM node AS profile\nEXPOSE 8790 9000/udp\nCMD ["a"]\nFROM node AS game\nEXPOSE 8787\nCMD ["b"]'
  });
  assert.equal(analysis.needsChoice, true);
  assert.deepEqual(analysis.recommended, ['.#static']);
  assert.deepEqual(analysis.candidates.map((candidate) => [candidate.label, candidate.port]), [
    ['Phaser game', 3000], ['WebSocket server', 3000], ['Docker service "profile"', 8790], ['Docker service "game"', 8787]
  ]);
  assert.deepEqual(analysis.composeServices.map((service) => service.role), ['postgres', 'application']);
});

test('workspaces are built from the project folder', async () => {
  const apps = await recommended({
    'package.json': json({ workspaces: ['apps/*'] }), 'package-lock.json': '{}',
    'apps/web/package.json': json({ name: 'web', scripts: { build: 'vite build' }, devDependencies: { vite: '7' } }), 'apps/web/index.html': '',
    'apps/api/package.json': json({ name: 'api', scripts: { start: 'node index.js' }, dependencies: { fastify: '5' } }), 'apps/api/index.js': 'app.listen({ port: process.env.PORT })'
  });
  assert.deepEqual(apps.map((app) => [app.name, app.root, app.build.useProjectRoot, app.build.kind]), [['api', 'apps/api', true, 'node'], ['web', 'apps/web', true, 'static']]);
});

test('schedules of other hosts are pointed out', async () => {
  const analysis = await analyze({
    'index.html': '',
    'netlify/functions/billing.mjs': 'export const config = { schedule: "0 5 * * *" };\nnew URL("/api/cron/billing", base)',
    'vercel.json': json({ crons: [{ path: '/api/clean', schedule: '0 0 * * *' }] })
  });
  assert.deepEqual(analysis.schedules, [{ name: 'billing', schedule: '0 5 * * *', path: '/api/cron/billing' }, { name: 'api-clean', schedule: '0 0 * * *', path: '/api/clean' }]);
});

test('an unknown folder is reported, not guessed', async () => {
  assert.equal((await analyze({ 'notes.txt': '' })).readiness, 'unsupported');
});

test('version requests become image tags', () => {
  const cases: Array<[string, string | null]> = [['22.15.x', '22.15'], ['v20.11.1', '20.11.1'], ['>=18', '24'], ['>=18 <21', '20'], ['^20.3', '20'], ['20 || 22', '22'], ['lts/jod', '22'], ['~18.19', '18.19'], ['', null]];
  for (const [request, expected] of cases) assert.equal(resolveNodeVersion(request), expected, request);
});

test('generated Dockerfiles run without root and keep secrets out of the image', () => {
  const dockerfile = generateDockerfile({
    build: { kind: 'node', runtimeVersion: '22', packageManager: 'npm', packageManagerVersion: '11.6.3', installCommand: 'npm ci', buildCommand: 'npm run build', startCommand: 'npm run start' },
    sourceRoot: '.', port: 3000, volumes: [{ name: 'uploads', mountPath: '/app/my uploads' }]
  });
  assert.match(dockerfile, /^FROM node:22-slim AS app$/m);
  assert.match(dockerfile, /npm install -g npm@11\.6\.3/);
  assert.match(dockerfile, /--mount=type=secret,id=vcloudrunner_env/);
  assert.match(dockerfile, /mkdir -p "\/app\/my uploads" && chown node:node/);
  assert.equal(dockerfile.split('\n').filter((line) => line.startsWith('USER ')).at(-1), 'USER node');
  assert.throws(() => generateDockerfile({ build: { kind: 'static', buildCommand: 'x\nVCLOUDRUNNER_SCRIPT\nUSER root' }, sourceRoot: '.', port: 3000 }), /reserved word/);
});

test('strict projects get verified database connections and HTTPS', async () => {
  const analysis = await analyze({
    'package.json': json({ scripts: { build: 'next build' }, dependencies: { next: '16', pg: '8' } }),
    'src/lib/env.ts': "const REQUIRED = 'verify-full';",
    'src/proxy.ts': "const proto = headers.get('x-forwarded-proto'); if (proto === 'http') { url.protocol = 'https'; return NextResponse.redirect(url); }"
  });
  assert.equal(analysis.database?.verifyTls, true);
  assert.equal(analysis.requiresHttps, true);
  assert.ok(analysis.notices.some((notice) => notice.code === 'requires-https'));
});

test('the program itself is started when a script is simple enough', async () => {
  const start = async (scripts: Record<string, string>) => (await analyze({ 'package.json': json({ scripts, dependencies: { express: '5' } }), 'index.js': 'process.env.PORT' })).candidates[0]?.build.startCommand;
  assert.equal(await start({ start: 'node --enable-source-maps dist/index.js' }), 'node --enable-source-maps dist/index.js');
  assert.equal(await start({ start: 'npm run serve', serve: 'node index.js' }), 'node index.js');
  assert.equal(await start({ start: 'node a.js && node b.js' }), 'npm run start');
  assert.equal(await start({ start: 'NODE_ENV=production node index.js' }), 'npm run start');
  assert.equal(await start({ prestart: 'node prepare.js', start: 'node index.js' }), 'npm run start');
});
