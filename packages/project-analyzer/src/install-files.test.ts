import assert from 'node:assert/strict';
import test from 'node:test';

import { generateDockerfile } from './dockerfile.js';
import { findInstallFiles } from './install-files.js';
import { mapProjectFiles } from './project-files.js';

const json = (value: unknown) => JSON.stringify(value);
const node = { kind: 'node', installCommand: 'npm ci --include=dev', buildCommand: 'npm run build', startCommand: 'npm start' } as const;
const find = (files: Record<string, string>, build: Parameters<typeof findInstallFiles>[1] = node) => findInstallFiles(mapProjectFiles(files), build);

test('packages are installed before the rest of the project is copied, so Docker can reuse them', async () => {
  const files = await find({ 'package.json': json({ dependencies: { express: '~5.1.0' }, scripts: { prepare: 'husky' } }), 'package-lock.json': '{}', 'src/index.js': '', 'tools/package.json': '{}' });
  assert.deepEqual(files, ['package.json', 'package-lock.json']);
  const lines = generateDockerfile({ build: node, sourceRoot: '.', port: 3000, installFiles: files }).split('\n');
  const at = (text: string) => lines.findIndex((line) => line.includes(text));
  assert.ok(at('COPY --chown=node:node ["package.json","package-lock.json","./"]') > 0);
  assert.ok(at('"package.json"') < at('/install.sh') && at('RUN --mount=type=cache,id=vcloudrunner-home') < at('COPY --chown=node:node . .') && at('COPY --chown=node:node . .') < at('/build.sh'));
});

test('members of a workspace keep their place', async () => {
  const files = await find({ 'package.json': json({ workspaces: ['apps/*'] }), 'apps/web/package.json': '{}', 'apps/my api/package.json': '{}', 'yarn.lock': '', '.yarn/releases/yarn.cjs': '' }, { ...node, installCommand: 'yarn install --immutable' });
  const dockerfile = generateDockerfile({ build: node, sourceRoot: '.', port: 3000, installFiles: files });
  assert.match(dockerfile, /^COPY --chown=node:node \["apps\/web\/package\.json","\.\/apps\/web\/"\]$/m);
  assert.match(dockerfile, /^COPY --chown=node:node \["apps\/my api\/package\.json","\.\/apps\/my api\/"\]$/m);
  assert.match(dockerfile, /^COPY --chown=node:node \["\.yarn\/releases\/yarn\.cjs","\.\/\.yarn\/releases\/"\]$/m);
});

test('an installation that may need other files gets all of them, as before', async () => {
  const pkg = (value: unknown) => ({ 'package.json': json(value) });
  assert.equal(await find(pkg({ scripts: { postinstall: 'node scripts/setup.js' } })), null);
  assert.equal(await find(pkg({ dependencies: { '@prisma/client': '6' } })), null);
  assert.equal(await find(pkg({ dependencies: { shared: 'file:../shared' } })), null);
  assert.equal(await find(pkg({ dependencies: { shared: './shared' } })), null);
  assert.equal(await find(pkg({ pnpm: { patchedDependencies: { x: 'fixes/x.patch' } } })), null);
  assert.equal(await find({ ...pkg({}), 'binding.gyp': '' }), null);
  assert.equal(await find({ ...pkg({ workspaces: ['a'] }), 'a/package.json': json({ bin: 'cli.js' }) }), null);
  assert.equal(await find({ ...pkg({ workspaces: ['a'] }), 'a/[x]/package.json': '{}' }), null);
  assert.equal(await find(pkg({}), { ...node, installCommand: 'npm ci && node setup.js' }), null);
  assert.equal(await find({ 'package.json': 'not json' }), null);
  assert.equal(await find({ 'index.js': '' }), null);
  const dockerfile = generateDockerfile({ build: node, sourceRoot: '.', port: 3000, installFiles: null });
  assert.ok(dockerfile.indexOf('COPY --chown=node:node . .') < dockerfile.indexOf('/install.sh'));
});

test('Python packages work the same way', async () => {
  const python = { kind: 'python', installCommand: 'pip install --user -r requirements.txt uvicorn', startCommand: 'python main.py' } as const;
  const files = await find({ 'requirements.txt': '-r requirements-base.txt\nflask==3\n', 'requirements-base.txt': 'jinja2', 'main.py': '' }, python);
  assert.deepEqual(files, ['requirements.txt', 'requirements-base.txt']);
  assert.match(generateDockerfile({ build: python, sourceRoot: '.', port: 3000, installFiles: files }), /\["requirements\.txt","requirements-base\.txt","\.\/"\][\s\S]+install\.sh[\s\S]+COPY --chown=app:app \. \./);
  for (const line of ['-e .', './lib', '-r other/list.txt', 'mine @ file:///app/lib']) assert.equal(await find({ 'requirements.txt': line }, python), null, line);
  assert.equal(await find({ 'pyproject.toml': '' }, { ...python, installCommand: 'pip install --user .' }), null);
});

test('Next.js continues from its last build, and starts empty when the cache is not wanted', () => {
  const build = { ...node, framework: 'Next.js' };
  const dockerfile = generateDockerfile({ build, sourceRoot: 'apps/web', port: 3000, buildCache: { id: 'c1', startEmpty: false } });
  assert.match(dockerfile, /mkdir -p "\/app\/\.next\/cache\/webpack" "\/app\/\.next\/cache\/turbopack"/);
  assert.match(dockerfile, /id=c1-webpack,target=\/app\/\.next\/cache\/webpack,uid=1000,gid=1000,sharing=locked/);
  assert.ok(!dockerfile.includes('-delete'));
  assert.match(generateDockerfile({ build, sourceRoot: '.', port: 3000, buildCache: { id: 'c1', startEmpty: true } }), /find "\/app\/\.next\/cache\/webpack" -mindepth 1 -delete/);
  assert.ok(!generateDockerfile({ build: { ...node, framework: 'Vite' }, sourceRoot: '.', port: 3000, buildCache: { id: 'c1', startEmpty: false } }).includes('.next'));
});
