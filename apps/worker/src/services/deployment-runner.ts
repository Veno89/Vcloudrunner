import {
  DOCKER_LABELS,
  buildProjectServiceInternalHostname,
  volumeNameFor,
  type DeploymentJobPayload,
  type DeploymentJobSecrets
} from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import { DeploymentFailure } from '../workers/deployment-errors.js';
import { readFreeDiskBytes } from './disk-space.js';
import type { AppNetworks } from './app-networks.js';
import { DATABASE_CA_PATH, type DatabaseTls } from './database-tls.js';
import { ReadinessError, type ReadinessProbe } from './readiness-probe.js';
import type { ContainerRuntimeManager } from './runtime/container-runtime-manager.js';
import type { DeploymentImageBuilder, PreparedImage } from './runtime/deployment-image-builder.js';
import type {
  RuntimeExecutionHooks,
  RuntimeExecutionResult,
  RuntimeExecutor
} from './runtime/runtime-executor.js';

const GRACEFUL_STOP_SECONDS = 30;
const SAVED_LOG_LINES = 2_000;
const SAVED_LOG_CHARACTERS = 500_000;
const MIN_FREE_DISK_BYTES = 2 * 1024 ** 3;
const RELEASE_COMMAND_TIMEOUT_MS = 10 * 60_000;
/** Docker resolves container names as DNS labels, which are limited to 63 characters. */
const MAX_SLUG_LENGTH = 32;

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class DeploymentRunner implements RuntimeExecutor {
  private readonly paused = new Map<string, string[]>();

  constructor(
    private readonly imageBuilder: DeploymentImageBuilder,
    private readonly runtime: ContainerRuntimeManager,
    private readonly networks: AppNetworks,
    private readonly readiness: Pick<ReadinessProbe, 'waitUntilReady'>,
    private readonly databaseTls: Pick<DatabaseTls, 'getAuthorityCertificate'>,
    private readonly freeDiskBytes: () => Promise<number | null> = readFreeDiskBytes,
    private readonly saveLogs: (deploymentId: string, text: string) => Promise<void> = async () => undefined
  ) {}

  async run(
    job: DeploymentJobPayload,
    secrets: DeploymentJobSecrets,
    hooks: RuntimeExecutionHooks
  ): Promise<RuntimeExecutionResult> {
    const serviceName = job.serviceName ?? 'app';
    const containerName = `vcloudrunner-${job.projectSlug.slice(0, MAX_SLUG_LENGTH)}-${job.deploymentId.slice(0, 8)}`;

    await this.removeLeftovers(job, serviceName);

    hooks.onStage('preparing');
    await this.assertDiskSpace(job);
    const image = await this.imageBuilder.prepareImage(job, secrets, hooks);
    let containerId: string | null = null;

    try {
      hooks.signal.throwIfAborted();
      hooks.onStage('starting');
      containerId = await this.startContainer({ job, secrets, serviceName, containerName, image });

      if (this.needsPreparation(job, image) && job.build?.releaseCommand) {
        await this.runReleaseCommand(containerId, job.build.releaseCommand, hooks);
      }

      hooks.onStage('checking');
      await this.waitUntilReady(job, containerId, containerName, hooks.signal);

      return { containerId, containerName, imageTag: image.imageTag, internalPort: job.runtime.containerPort };
    } catch (error) {
      if (containerId) {
        await this.copyLastOutput(containerId, hooks);
      }
      await this.discard(job, { containerId: containerId ?? '', imageTag: image.imageTag });
      throw error;
    }
  }

  async discard(
    job: DeploymentJobPayload,
    result: Pick<RuntimeExecutionResult, 'containerId' | 'imageTag'>
  ): Promise<void> {
    if (result.containerId) {
      await this.runtime.removeContainer(result.containerId);
    }

    // The image of a rollback belongs to an earlier version and must survive a failed attempt.
    if (job.source.type !== 'built-image') {
      await this.imageBuilder.removeImage(result.imageTag).catch((error: unknown) => {
        logger.warn('could not remove an unused image', { imageTag: result.imageTag, message: getErrorMessage(error) });
      });
    }

    await this.resumePrevious(job.deploymentId);
  }

  async retirePrevious(job: DeploymentJobPayload): Promise<void> {
    this.paused.delete(job.deploymentId);
    const containers = await this.runtime.listManagedContainers({
      projectId: job.projectId,
      serviceName: job.serviceName ?? 'app'
    });

    for (const container of containers) {
      if (container.deploymentId === job.deploymentId) {
        continue;
      }
      await this.runtime.stopContainer(container.id, GRACEFUL_STOP_SECONDS);
      await this.keepLogs(container);
      await this.runtime.removeContainer(container.id);
    }
  }

  /** The reason for a problem is often in the messages of the version before. */
  private async keepLogs(container: { id: string; deploymentId: string }) {
    try {
      const text = await this.runtime.readLogs(container.id, { tail: SAVED_LOG_LINES });
      if (text.trim()) {
        // PostgreSQL cannot store the character 0.
        await this.saveLogs(container.deploymentId, text.slice(-SAVED_LOG_CHARACTERS).replaceAll('\0', ''));
      }
    } catch (error) {
      logger.warn('could not keep the messages of the previous version', { deploymentId: container.deploymentId, message: getErrorMessage(error) });
    }
  }

  /** A full disk can damage databases, so a build is refused before it comes to that. */
  private async assertDiskSpace(job: DeploymentJobPayload) {
    const free = job.source.type === 'built-image' ? null : await this.freeDiskBytes();
    if (free !== null && free < MIN_FREE_DISK_BYTES) {
      throw new DeploymentFailure('DEPLOYMENT_DISK_FULL', `Only ${Math.round(free / 1024 ** 2)} MB of disk space are left. A deployment needs at least 2 GB.`, false);
    }
  }

  /** An earlier version must not prepare a database that a later one already changed. */
  private needsPreparation(job: DeploymentJobPayload, image: PreparedImage) {
    return image.generated && (job.source.type !== 'built-image' || job.source.prepare === true);
  }

  /** Two versions must never write to the same files, so storage means the old one stops first. */
  private replacesInPlace(job: DeploymentJobPayload) {
    return (job.volumes?.length ?? 0) > 0;
  }

  private async startContainer(input: {
    job: DeploymentJobPayload;
    secrets: DeploymentJobSecrets;
    serviceName: string;
    containerName: string;
    image: PreparedImage;
  }) {
    const { job, secrets, serviceName, containerName, image } = input;
    const networkName = await this.networks.ensure(job.projectId);
    const ownerLabels = {
      [DOCKER_LABELS.managed]: 'true',
      [DOCKER_LABELS.projectId]: job.projectId,
      [DOCKER_LABELS.service]: serviceName
    };
    const volumes = (job.volumes ?? []).map((volume) => ({
      ...volume,
      volumeName: volumeNameFor(job.projectId, serviceName, volume.name)
    }));

    for (const volume of volumes) {
      await this.runtime.createVolume(volume.volumeName, { ...ownerLabels, [DOCKER_LABELS.role]: 'app-data', [DOCKER_LABELS.projectName]: job.projectName ?? job.projectSlug });
    }

    if (this.replacesInPlace(job)) {
      await this.pausePrevious(job, serviceName);
    }

    const hasReleaseCommand = this.needsPreparation(job, image) && Boolean(job.build?.releaseCommand);
    const { containerId } = await this.runtime.startContainer({
      name: containerName,
      imageTag: image.imageTag,
      env: {
        ...(hasReleaseCommand ? { VCLOUDRUNNER_WAIT_FOR_RELEASE: '1' } : {}),
        // Lets programs verify the application database. Node.js, libpq and most drivers read these.
        NODE_EXTRA_CA_CERTS: DATABASE_CA_PATH,
        PGSSLROOTCERT: DATABASE_CA_PATH,
        ...secrets.env,
        // Set last: an app that listens elsewhere could never be reached.
        PORT: String(job.runtime.containerPort)
      },
      labels: {
        ...ownerLabels,
        [DOCKER_LABELS.role]: 'app',
        [DOCKER_LABELS.deploymentId]: job.deploymentId
      },
      networkName,
      networkAliases: [buildProjectServiceInternalHostname(job.projectSlug, serviceName)],
      containerPort: job.runtime.containerPort,
      memoryMb: job.runtime.memoryMb,
      cpuMillicores: job.runtime.cpuMillicores,
      volumes,
      ...(job.command ? { command: job.command } : {}),
      files: [{ path: DATABASE_CA_PATH, content: await this.databaseTls.getAuthorityCertificate() }],
      hardened: image.generated,
      ...(job.runtime.healthCheck ? { healthCheck: job.runtime.healthCheck } : {}),
      ...(job.runtime.restartPolicy ? { restartPolicy: job.runtime.restartPolicy } : {})
    });

    return containerId;
  }

  /**
   * Generated images wait for `/tmp/vcloudrunner-released` before starting the app when a release
   * command is set, so migrations finish before the new code runs.
   */
  private async runReleaseCommand(containerId: string, command: string, hooks: RuntimeExecutionHooks) {
    hooks.onLog(`Running before start: ${command}`);
    const result = await this.runtime.exec(
      containerId,
      ['sh', '-c', `(${command}) 2>&1 && touch /tmp/vcloudrunner-released`],
      RELEASE_COMMAND_TIMEOUT_MS
    );

    for (const line of result.output.split(/\r?\n/).filter((item) => item.trim().length > 0).slice(-200)) {
      hooks.onLog(line);
    }

    if (result.exitCode !== 0) {
      throw new DeploymentFailure(
        'DEPLOYMENT_RELEASE_COMMAND_FAILED',
        `"${command}" failed with exit code ${result.exitCode}.`,
        false
      );
    }
  }

  private async waitUntilReady(
    job: DeploymentJobPayload,
    containerId: string,
    containerName: string,
    signal: AbortSignal
  ) {
    try {
      await this.readiness.waitUntilReady({
        containerId,
        containerName,
        port: (job.serviceKind ?? 'web') === 'web' ? job.runtime.containerPort : null,
        ...(job.build?.healthCheckPath ? { path: job.build.healthCheckPath } : {}),
        timeoutMs: env.DEPLOYMENT_READY_TIMEOUT_MS,
        signal
      });
    } catch (error) {
      if (error instanceof ReadinessError) {
        throw new DeploymentFailure(
          error.reason === 'out-of-memory' ? 'DEPLOYMENT_OUT_OF_MEMORY' : 'DEPLOYMENT_NOT_READY',
          error.message,
          false
        );
      }
      throw error;
    }
  }

  private async copyLastOutput(containerId: string, hooks: RuntimeExecutionHooks) {
    try {
      const output = await this.runtime.readLogs(containerId, { tail: 60 });
      const lines = output.split(/\r?\n/).filter((line) => line.length > 0);
      if (lines.length > 0) {
        hooks.onLog('Last messages from the application:');
        for (const line of lines) {
          hooks.onLog(line.replace(/^\S+Z\s/, ''), 'error');
        }
      }
    } catch (error) {
      logger.warn('could not read the output of a failed application', { containerId, message: getErrorMessage(error) });
    }
  }

  private async pausePrevious(job: DeploymentJobPayload, serviceName: string) {
    const paused: string[] = [];
    this.paused.set(job.deploymentId, paused);

    for (const container of await this.listPrevious(job, serviceName)) {
      if (container.state === 'running' || container.state === 'restarting') {
        paused.push(container.id);
        await this.runtime.stopContainer(container.id, GRACEFUL_STOP_SECONDS);
      }
    }
  }

  /** Only starts what this deployment paused: an app that a person stopped stays stopped. */
  private async resumePrevious(deploymentId: string) {
    const containerIds = this.paused.get(deploymentId) ?? [];
    this.paused.delete(deploymentId);

    for (const containerId of containerIds) {
      await this.runtime.startExistingContainer(containerId).catch((error: unknown) => {
        logger.error('could not start the previous version again', { containerId, message: getErrorMessage(error) });
      });
    }
  }

  private async listPrevious(job: DeploymentJobPayload, serviceName: string) {
    const containers = await this.runtime.listManagedContainers({ projectId: job.projectId, serviceName });
    return containers.filter((container) => container.deploymentId !== job.deploymentId);
  }

  /** A retried job may find the container of its own interrupted attempt. */
  private async removeLeftovers(job: DeploymentJobPayload, serviceName: string) {
    const containers = await this.runtime.listManagedContainers({ projectId: job.projectId, serviceName });
    for (const container of containers) {
      if (container.deploymentId === job.deploymentId) {
        await this.runtime.removeContainer(container.id);
      }
    }
  }
}
