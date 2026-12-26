import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

await import('../../test/worker-test-env.js');
const { DockerImageBuilder } = await import('./docker-image-builder.js');
const { ProcessFailedError } = await import('../process-runner.js');

const build = { kind: 'node', installCommand: 'npm ci', buildCommand: 'npm run build', startCommand: 'npm start' };
const job = { projectId: 'p1', projectSlug: 'shop', deploymentId: 'd1', serviceName: 'app', build, runtime: { containerPort: 3000 }, source: { type: 'git', repositoryUrl: 'https://example.com/shop.git', branch: 'main' } };

/** Builds a project from Git with an invented Docker. Each entry says how one build ends. */
async function runBuilds(results: Array<{ output: string[]; error?: string }>) {
  const directory = await mkdtemp(join(tmpdir(), 'vcr-build-'));
  const dockerfiles: string[] = [];
  const builder = new DockerImageBuilder(async (command, args, options) => {
    if (command === 'git') {
      const target = args.at(-1)!;
      await mkdir(target, { recursive: true });
      await writeFile(join(target, 'package.json'), '{}');
      return;
    }
    dockerfiles.push(await readFile(args[args.indexOf('--file') + 1]!, 'utf8'));
    const result = results.shift()!;
    result.output.forEach((line) => options?.onLine?.(line));
    if (result.error) throw new ProcessFailedError(1, [result.error], 'docker');
  }, directory, directory);
  const stages: string[] = [];
  try {
    await builder.prepareImage(job as never, { env: {} } as never, { signal: new AbortController().signal, onLog: () => undefined, onStage: (stage: string) => { stages.push(stage); } } as never);
    return { dockerfiles, stages, error: null };
  } catch (error) {
    return { dockerfiles, stages, error: error as Error };
  } finally {
    await rm(directory, { recursive: true });
  }
}

const INSTALL = '#9 [app 6/9] RUN --mount=type=cache /vcloudrunner/install.sh';
const BUILD = '#11 [app 9/9] RUN --mount=type=cache /vcloudrunner/build.sh';
const installsFirst = (dockerfile: string) => dockerfile.indexOf('/install.sh') < dockerfile.indexOf('COPY --chown=node:node . .');

test('packages that need more of the project are installed again with everything', async () => {
  const { dockerfiles, error } = await runBuilds([{ output: [INSTALL], error: 'Cannot find module ./setup.js' }, { output: [INSTALL, BUILD] }]);
  assert.equal(error, null);
  assert.deepEqual(dockerfiles.map(installsFirst), [true, false]);
});

test('a problem in the project itself, or with the connection, is reported at once', async () => {
  const broken = await runBuilds([{ output: [INSTALL, BUILD], error: 'Type error: x' }]);
  assert.equal(broken.dockerfiles.length, 1);
  assert.match(broken.error!.message, /Type error/);
  assert.equal((await runBuilds([{ output: [INSTALL], error: 'npm error code ETIMEDOUT' }])).dockerfiles.length, 1);
});
