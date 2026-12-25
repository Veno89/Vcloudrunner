import assert from 'node:assert/strict';
import test from 'node:test';

const { isBuiltByDockerfile } = await import('./folder-imports.service.js');

const service = (values: Record<string, unknown>) => ({ name: 'app', kind: 'web', sourceRoot: '.', exposure: 'public', runtime: { containerPort: 3000, memoryMb: 512, cpuMillicores: 500 }, ...values });
const dockerfile = { kind: 'dockerfile', dockerfilePath: 'Dockerfile' };

test('.dockerignore counts only when the own Dockerfile in the main folder builds everything', () => {
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile })]), true);
  // A finished image next to it, such as Redis, is not built at all.
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile }), service({ name: 'redis', kind: 'worker', exposure: 'internal', image: 'redis:7-alpine' })]), true);
  assert.equal(isBuiltByDockerfile([service({ build: { kind: 'static' } })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile }), service({ name: 'site', build: { kind: 'static' } })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: dockerfile, sourceRoot: 'server' })]), false);
  assert.equal(isBuiltByDockerfile([service({ build: { kind: 'dockerfile', dockerfilePath: 'docker/Dockerfile' } })]), false);
  assert.equal(isBuiltByDockerfile([service({})]), false);
});
