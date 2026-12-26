import { createHmac, randomUUID } from 'node:crypto';
import { access, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  GENERATED_DOCKERFILE,
  analyzeProject,
  findInstallFiles,
  generateDockerfile,
  readProjectDirectory,
  type ProjectAnalysis
} from '@vcloudrunner/project-analyzer';
import {
  DOCKER_LABELS,
  PUBLIC_SETTING,
  type DeploymentJobPayload,
  type DeploymentJobSecrets,
  type ServiceBuildConfig
} from '@vcloudrunner/shared-types';

import { env } from '../../config/env.js';
import { logger } from '../../logger/logger.js';
import { DeploymentFailure } from '../../workers/deployment-errors.js';
import { normalizeDeploymentSourceRoot, resolveDeploymentProjectPath } from '../deployment-source-root.js';
import { gitEnvironment } from '../git.js';
import { ProcessFailedError, runProcess, type ProcessRunner } from '../process-runner.js';
import { summarizeBuildError } from '../build-error-summary.js';
import { extractSnapshot } from '../snapshot-extractor.js';
import type { DeploymentImageBuilder, PreparedImage } from './deployment-image-builder.js';
import type { RuntimeExecutionHooks } from './runtime-executor.js';

const TEMPORARY_PROBLEM = /(ETIMEDOUT|ECONNRESET|EAI_AGAIN|TLS handshake timeout|i\/o timeout|429 Too Many Requests|failed to resolve source metadata|no space left on device)/i;
const ANALYSIS_TIMEOUT_MS = 90_000;
const GENERATED_LABEL = 'vcloudrunner.generated';
const IGNORED_IN_BUILD = ['.git', '**/node_modules', '**/.next/cache', `${GENERATED_DOCKERFILE}*`, '**/.DS_Store'];

function shellQuote(value: string) {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function toShellEnvironment(values: Record<string, string>) {
  return `${Object.entries(values)
    .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join('\n')}\n`;
}

function describeGitFailure(error: unknown, source: { repositoryUrl: string; branch: string }) {
  const text = error instanceof Error ? error.message : String(error);

  if (/remote branch .* not found|couldn't find remote ref/i.test(text)) {
    return new DeploymentFailure('DEPLOYMENT_SOURCE_UNAVAILABLE', `The branch "${source.branch}" does not exist in ${source.repositoryUrl}.`, false);
  }
  if (/authentication failed|could not read username|permission denied|403/i.test(text)) {
    return new DeploymentFailure('DEPLOYMENT_REPOSITORY_AUTH_FAILED', `${source.repositoryUrl} is private or does not exist. Connect GitHub, or check the address.`, false);
  }
  if (/repository .*not found|404/i.test(text)) {
    return new DeploymentFailure('DEPLOYMENT_REPOSITORY_NOT_FOUND', `${source.repositoryUrl} was not found.`, false);
  }

  const detail = text.split('\n').findLast((line) => /fatal|error/i.test(line)) ?? text;
  return new DeploymentFailure(
    'DEPLOYMENT_SOURCE_UNAVAILABLE',
    `The code could not be downloaded from ${source.repositoryUrl}. ${detail}`,
    !/certificate/i.test(text)
  );
}

async function exists(path: string) {
  return access(path).then(() => true, () => false);
}

export class DockerImageBuilder implements DeploymentImageBuilder {
  constructor(
    private readonly run: ProcessRunner = runProcess,
    private readonly workDirectory = env.WORK_DIR,
    private readonly snapshotDirectory = env.SNAPSHOT_DIR
  ) {}

  async prepareImage(
    job: DeploymentJobPayload,
    secrets: DeploymentJobSecrets,
    hooks: RuntimeExecutionHooks
  ): Promise<PreparedImage> {
    const imageTag = `vcloudrunner/${job.projectSlug}:${job.deploymentId}`;

    if (job.source.type === 'built-image') {
      return this.reuseImage(job.source.imageTag, hooks);
    }
    if (job.source.type === 'image') {
      return this.pullImage(job.source.image, imageTag, hooks);
    }

    const workspace = join(this.workDirectory, job.deploymentId);
    const projectDirectory = join(workspace, 'project');

    try {
      await rm(workspace, { recursive: true, force: true });
      await mkdir(workspace, { recursive: true });

      if (job.source.type === 'git') {
        await this.cloneRepository(job.source, projectDirectory, secrets.gitAccessToken, hooks);
      } else {
        await this.unpackSnapshot(job.source.snapshotId, projectDirectory, hooks);
      }

      return await this.buildImage({ job, secrets, hooks, imageTag, workspace, projectDirectory });
    } finally {
      await rm(workspace, { recursive: true, force: true }).catch((error: unknown) => {
        logger.warn('could not remove the build folder', {
          deploymentId: job.deploymentId,
          message: error instanceof Error ? error.message : String(error)
        });
      });
    }
  }

  /** Finds out how a repository can run, without building or starting anything. */
  async analyzeRepository(input: { repositoryUrl: string; branch: string; accessToken?: string }): Promise<ProjectAnalysis> {
    const workspace = join(this.workDirectory, randomUUID());
    const hooks: RuntimeExecutionHooks = { signal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS), onLog: () => undefined, onStage: () => undefined };
    try {
      await mkdir(workspace, { recursive: true });
      const directory = join(workspace, 'project');
      await this.cloneRepository(input, directory, input.accessToken, hooks);
      const folderName = input.repositoryUrl.split('/').filter(Boolean).at(-1)?.replace(/\.git$/, '');
      return await analyzeProject(await readProjectDirectory(directory), folderName ? { folderName } : {});
    } finally {
      await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async removeImage(imageTag: string): Promise<void> {
    if (!imageTag.startsWith('vcloudrunner/')) {
      return;
    }

    try {
      await this.run('docker', ['image', 'rm', '--force', imageTag]);
    } catch (error) {
      if (!(error instanceof ProcessFailedError) || !/no such image/i.test(error.message)) {
        throw error;
      }
    }
  }

  private async reuseImage(imageTag: string, hooks: RuntimeExecutionHooks): Promise<PreparedImage> {
    const output: string[] = [];
    try {
      await this.run('docker', ['image', 'inspect', '--format', `{{index .Config.Labels "${GENERATED_LABEL}"}}`, imageTag], {
        signal: hooks.signal,
        onLine: (line) => output.push(line)
      });
    } catch {
      hooks.signal.throwIfAborted();
      throw new DeploymentFailure(
        'DEPLOYMENT_IMAGE_UNAVAILABLE',
        'This version is no longer stored on this computer, so it cannot be restored.',
        false
      );
    }

    hooks.onLog('Using the stored version. Nothing has to be built again.');
    return { imageTag, generated: output[0]?.trim() === 'true' };
  }

  private async pullImage(image: string, imageTag: string, hooks: RuntimeExecutionHooks): Promise<PreparedImage> {
    hooks.onLog(`Downloading ${image}`);
    try {
      await this.run('docker', ['pull', '--', image], { signal: hooks.signal, onLine: (line) => hooks.onLog(line) });
      await this.run('docker', ['tag', image, imageTag], { signal: hooks.signal });
    } catch (error) {
      hooks.signal.throwIfAborted();
      const message = error instanceof Error ? error.message : String(error);
      throw new DeploymentFailure(
        'DEPLOYMENT_IMAGE_UNAVAILABLE',
        `The image "${image}" could not be downloaded. ${message}`,
        /timeout|temporary|connection|EOF/i.test(message)
      );
    }

    return { imageTag, generated: false };
  }

  private async cloneRepository(
    source: { repositoryUrl: string; branch: string; commitSha?: string },
    projectDirectory: string,
    accessToken: string | undefined,
    hooks: RuntimeExecutionHooks
  ) {
    const git = (args: string[]) => this.run('git', args, {
      signal: hooks.signal,
      env: gitEnvironment(source.repositoryUrl, accessToken),
      onLine: (line) => hooks.onLog(line)
    });

    hooks.onLog(`Downloading ${source.repositoryUrl} (${source.branch})`);
    try {
      await git(['clone', '--depth', '1', '--single-branch', '--branch', source.branch, '--', source.repositoryUrl, projectDirectory]);

      if (source.commitSha) {
        hooks.onLog(`Using commit ${source.commitSha.slice(0, 12)}`);
        await git(['-C', projectDirectory, 'fetch', '--depth', '1', 'origin', source.commitSha]);
        await git(['-C', projectDirectory, 'checkout', '--detach', 'FETCH_HEAD']);
      }
    } catch (error) {
      hooks.signal.throwIfAborted();
      throw describeGitFailure(error, source);
    }
  }

  private async unpackSnapshot(snapshotId: string, projectDirectory: string, hooks: RuntimeExecutionHooks) {
    const archive = join(this.snapshotDirectory, `${snapshotId}.tar.gz`);
    if (!/^[0-9a-f-]{36}$/.test(snapshotId) || !(await exists(archive))) {
      throw new DeploymentFailure(
        'DEPLOYMENT_SOURCE_UNAVAILABLE',
        'The stored copy of the project folder is missing. Deploy again from the folder.',
        false
      );
    }

    hooks.onLog('Preparing the project files');
    await extractSnapshot(archive, projectDirectory, hooks.signal);
  }

  private async resolveBuild(job: DeploymentJobPayload, projectDirectory: string, sourceRoot: string, hooks: RuntimeExecutionHooks): Promise<ServiceBuildConfig> {
    if (job.build) {
      return job.build;
    }

    const analysis = await analyzeProject(await readProjectDirectory(projectDirectory));
    const candidate = analysis.candidates.find((item) => analysis.recommended.includes(item.id) && item.root === sourceRoot)
      ?? analysis.candidates.find((item) => item.root === sourceRoot);
    if (!candidate) {
      throw new DeploymentFailure(
        'DEPLOYMENT_DOCKERFILE_NOT_FOUND',
        `Vcloudrunner does not recognise how to run ${sourceRoot === '.' ? 'this project' : `the folder "${sourceRoot}"`}. Choose the type of application under Settings, Advanced, or add a Dockerfile.`,
        false
      );
    }

    hooks.onLog(`Detected: ${candidate.label}`);
    return candidate.build;
  }

  private async buildImage(input: {
    job: DeploymentJobPayload;
    secrets: DeploymentJobSecrets;
    hooks: RuntimeExecutionHooks;
    imageTag: string;
    workspace: string;
    projectDirectory: string;
  }): Promise<PreparedImage> {
    const { job, secrets, hooks, imageTag, workspace, projectDirectory } = input;
    const sourceRoot = normalizeDeploymentSourceRoot(job.serviceSourceRoot);
    const build = await this.resolveBuild(job, projectDirectory, sourceRoot, hooks);
    const generated = build.kind !== 'dockerfile';
    const contextDirectory = build.useProjectRoot
      ? projectDirectory
      : resolveDeploymentProjectPath(projectDirectory, sourceRoot);

    if (!(await exists(contextDirectory))) {
      throw new DeploymentFailure('DEPLOYMENT_CONFIGURATION_ERROR', `The folder "${sourceRoot}" does not exist in the project.`, false);
    }

    let dockerfile: string;
    const installFiles = generated ? await findInstallFiles(await readProjectDirectory(contextDirectory), build) : null;
    const writeGenerated = (firstFiles: readonly string[] | null) => writeFile(dockerfile, generateDockerfile({
      build,
      sourceRoot,
      port: job.runtime.containerPort,
      volumes: job.volumes ?? [],
      installFiles: firstFiles,
      buildCache: { id: `vcloudrunner-build-${job.projectId}-${job.serviceName ?? 'app'}`, startEmpty: job.noCache === true }
    }));
    if (generated) {
      dockerfile = join(contextDirectory, GENERATED_DOCKERFILE);
      await writeGenerated(installFiles);
      await writeFile(`${dockerfile}.dockerignore`, `${IGNORED_IN_BUILD.join('\n')}\n`);
    } else {
      dockerfile = resolveDeploymentProjectPath(projectDirectory, build.dockerfilePath ?? 'Dockerfile');
      if (!(await exists(dockerfile))) {
        throw new DeploymentFailure('DEPLOYMENT_DOCKERFILE_NOT_FOUND', `The file "${build.dockerfilePath ?? 'Dockerfile'}" does not exist in the project.`, false);
      }
    }

    const secretFile = join(workspace, 'build.env');
    const environment = toShellEnvironment(secrets.env);
    await writeFile(secretFile, environment, { mode: 0o600 });

    const publicVariables = Object.entries(secrets.env)
      .filter(([key]) => PUBLIC_SETTING.test(key));
    const args = [
      'buildx', 'build', '--progress=plain', '--load', '--provenance=false',
      '--file', dockerfile,
      '--tag', imageTag,
      '--label', `${DOCKER_LABELS.managed}=true`,
      '--label', `${DOCKER_LABELS.projectId}=${job.projectId}`,
      '--label', `${DOCKER_LABELS.service}=${job.serviceName ?? 'app'}`,
      '--label', `${DOCKER_LABELS.deploymentId}=${job.deploymentId}`,
      '--label', `${GENERATED_LABEL}=${generated}`,
      ...(job.noCache ? ['--no-cache'] : []),
      ...(generated
        ? [
            '--secret', `id=vcloudrunner_env,src=${secretFile}`,
            '--build-arg', `VCLOUDRUNNER_ENV_REVISION=${createHmac('sha256', env.ENCRYPTION_KEY).update(environment).digest('hex').slice(0, 16)}`
          ]
        // Only values that end up in the finished website anyway. Build arguments are not secret.
        : publicVariables.flatMap(([key]) => ['--build-arg', key])),
      ...(build.dockerfileTarget ? ['--target', build.dockerfileTarget] : []),
      contextDirectory
    ];

    let installing = false;
    const runBuild = () => this.run('docker', args, {
      signal: hooks.signal,
      env: { DOCKER_BUILDKIT: '1', ...(generated ? {} : Object.fromEntries(publicVariables)) },
      onLine: (line) => {
        if (/\] RUN .*\/install\.sh/.test(line)) {
          installing = true;
          hooks.onStage('installing');
        } else if (/\] RUN .*\/build\.sh/.test(line)) {
          installing = false;
          hooks.onStage('building');
        }
        hooks.onLog(line);
      }
    });

    try {
      await runBuild().catch(async (error: unknown) => {
        if (!installFiles || !installing || hooks.signal.aborted || !(error instanceof ProcessFailedError) || TEMPORARY_PROBLEM.test(error.message)) {
          throw error;
        }
        // A project can need more for its packages than anybody can tell from outside.
        hooks.onLog('Installing the packages again, with all files of the project');
        await writeGenerated(null);
        await runBuild();
      });
    } catch (error) {
      hooks.signal.throwIfAborted();
      if (error instanceof ProcessFailedError) {
        const text = error.message;
        if (/no space left on device/i.test(text)) {
          throw new DeploymentFailure('DEPLOYMENT_DISK_FULL', 'The disk is full, so the application could not be built.', false);
        }
        const temporary = TEMPORARY_PROBLEM.test(text);
        throw new DeploymentFailure('DEPLOYMENT_BUILD_FAILED', summarizeBuildError(error.lastLines) || 'The application could not be built.', temporary);
      }
      throw error;
    }

    return { imageTag, generated };
  }
}
