import { createHmac } from 'node:crypto';

import {
  PUBLIC_SETTING,
  REDIS_COMMAND,
  isOwnRedis,
  isPublicWebServiceTarget,
  normalizeProjectServices,
  resolveProjectService,
  type DeploymentJobPayload,
  type DeploymentJobSecrets,
  type DeploymentRuntimeConfig,
  type DeploymentSource,
  type HealthCheckConfig,
  type RestartPolicyName,
  type ProjectServiceDefinition,
  type WaitingChanges
} from '@vcloudrunner/shared-types';
import { sealJson } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { FOREIGN_KEY_VIOLATION, UNIQUE_VIOLATION, violatesConstraint } from '../../db/errors.js';
import { DeploymentQueue } from '../../queue/deployment-queue.js';
import {
  DeploymentAlreadyActiveError,
  DeploymentCancellationNotAllowedError,
  DeploymentNotFoundError,
  DeploymentQueueUnavailableError,
  DeploymentRollbackNotAllowedError,
  InvalidProjectServiceError,
  NotEnoughDiskSpaceError,
  ProjectNotFoundError,
  ProjectSourceMissingError,
  RuntimeActionRejectedError
} from '../../server/domain-errors.js';
import { CryptoService } from '../../services/crypto.service.js';
import { WorkerRuntimeClient, type WorkerRuntime } from '../../services/worker-runtime.client.js';
import { EnvironmentRepository } from '../environment/environment.repository.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import { ProjectDomainsRepository } from '../projects/project-domains.repository.js';
import { ProjectsRepository } from '../projects/projects.repository.js';
import { DeploymentsRepository, type CreateDeploymentInput } from './deployments.repository.js';
import { createProjectServiceDiscoveryEnv } from './service-discovery-env.js';

/** Changes when a service that runs a finished image has to be started again. */
function describeImageService(service: ProjectServiceDefinition) {
  return JSON.stringify([service.image, service.runtime ?? null, service.volumes ?? null, ...(isOwnRedis(service) ? [REDIS_COMMAND] : [])]);
}

/** Each line starts with the time that Docker added. */
function parseLogs(text: string) {
  return text.split('\n').flatMap((line) => {
    const [, timestamp, message] = /^(\d{4}-\d\d-\d\dT\S+Z) ?(.*)$/.exec(line.trimEnd()) ?? [];
    return timestamp ? [{ timestamp, message: message ?? '' }] : [];
  });
}

const LISTED_DEPLOYMENTS = 100;
const MIN_FREE_DISK_BYTES = 2 * 1024 ** 3;

function createDefaultProjectDomainHost(projectSlug: string) {
  return `${projectSlug}.${env.PLATFORM_DOMAIN}`;
}

function buildPublicRouteHosts(input: {
  projectSlug: string;
  claimedHosts: readonly string[];
}) {
  const defaultHost = createDefaultProjectDomainHost(input.projectSlug);
  const hosts = [defaultHost];

  for (const host of input.claimedHosts) {
    if (host !== defaultHost) {
      hosts.push(host);
    }
  }

  return hosts;
}

type ProjectRow = NonNullable<Awaited<ReturnType<ProjectsRepository['findById']>>>;

type CreateDeploymentRequest = CreateDeploymentInput & {
  correlationId: string;
  /** Start this stored image instead of building the project. */
  builtImage?: { imageTag: string; fromDeploymentId: string; prepare?: boolean };
};

interface DeploymentsServiceDependencies {
  runtime?: WorkerRuntime;
  deploymentsRepository?: DeploymentsRepository;
  projectsRepository?: ProjectsRepository;
  projectDomainsRepository?: ProjectDomainsRepository;
  environmentRepository?: EnvironmentRepository;
  cryptoService?: CryptoService;
  projectDatabasesService?: Pick<ProjectDatabasesService, 'listInjectedEnvironmentForProjectService'>;
  githubTokenProvider?: { getInstallationForProject(installationId: number | null): Promise<string | null> };
  /** Free space on the disk of this computer, which containers cannot see. Null when unknown. */
  getFreeDiskBytes?: () => number | null;
}

type StoredVersion = NonNullable<Awaited<ReturnType<DeploymentsRepository['findById']>>>;

export class DeploymentsService {
  private readonly deploymentsRepository: DeploymentsRepository;
  private readonly projectsRepository: ProjectsRepository;
  private readonly projectDomainsRepository: ProjectDomainsRepository;
  private readonly environmentRepository: EnvironmentRepository;
  private readonly cryptoService: CryptoService;
  private readonly projectDatabasesService: Pick<ProjectDatabasesService, 'listInjectedEnvironmentForProjectService'>;
  private readonly runtime: WorkerRuntime;
  private readonly getFreeDiskBytes: () => number | null;
  private readonly githubTokenProvider: { getInstallationForProject(installationId: number | null): Promise<string | null> };

  constructor(
    db: DbClient,
    private readonly deploymentQueue: DeploymentQueue,
    dependencies: DeploymentsServiceDependencies = {}
  ) {
    this.deploymentsRepository = dependencies.deploymentsRepository ?? new DeploymentsRepository(db);
    this.projectsRepository = dependencies.projectsRepository ?? new ProjectsRepository(db);
    this.projectDomainsRepository = dependencies.projectDomainsRepository ?? new ProjectDomainsRepository(db);
    this.environmentRepository = dependencies.environmentRepository ?? new EnvironmentRepository(db);
    this.cryptoService = dependencies.cryptoService ?? new CryptoService();
    this.projectDatabasesService = dependencies.projectDatabasesService ?? {
      listInjectedEnvironmentForProjectService: async () => ({})
    };
    this.runtime = dependencies.runtime ?? new WorkerRuntimeClient();
    this.getFreeDiskBytes = dependencies.getFreeDiskBytes ?? (() => null);
    this.githubTokenProvider = dependencies.githubTokenProvider ?? {
      getInstallationForProject: async () => null
    };
  }

  async createDeployment(input: CreateDeploymentRequest) {
    const freeDiskBytes = input.builtImage ? null : this.getFreeDiskBytes();
    if (freeDiskBytes !== null && freeDiskBytes < MIN_FREE_DISK_BYTES) {
      throw new NotEnoughDiskSpaceError(freeDiskBytes);
    }
    const project = await this.projectsRepository.findById(input.projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const services = normalizeProjectServices(project.services);
    const selectedService = resolveProjectService(services, input.serviceName);
    if (!selectedService) {
      throw new InvalidProjectServiceError(input.serviceName ?? 'unknown');
    }

    const healthCheck = (input.runtime?.healthCheck ?? selectedService.runtime?.healthCheck) as HealthCheckConfig | undefined;
    const restartPolicy = (input.runtime?.restartPolicy ?? selectedService.runtime?.restartPolicy) as RestartPolicyName | undefined;
    const runtime: DeploymentRuntimeConfig = {
      containerPort:
        input.runtime?.containerPort
        ?? selectedService.runtime?.containerPort
        ?? env.DEPLOYMENT_DEFAULT_CONTAINER_PORT,
      memoryMb:
        input.runtime?.memoryMb
        ?? selectedService.runtime?.memoryMb
        ?? env.DEPLOYMENT_DEFAULT_MEMORY_MB,
      cpuMillicores:
        input.runtime?.cpuMillicores
        ?? selectedService.runtime?.cpuMillicores
        ?? env.DEPLOYMENT_DEFAULT_CPU_MILLICORES,
      ...(healthCheck ? { healthCheck } : {}),
      ...(restartPolicy ? { restartPolicy } : {})
    };

    let deployment;
    try {
      deployment = await this.deploymentsRepository.createIfNoActiveDeployment({
        projectId: input.projectId,
        commitSha: input.commitSha,
        branch: input.branch,
        sourceSnapshotId: input.sourceSnapshotId,
        serviceName: selectedService.name,
        metadata: {
          ...(input.metadata ?? {}),
          ...(selectedService.image ? { imageService: describeImageService(selectedService) } : {}),
          // A stored image may have been built with other settings than the ones of now, unless only those
          // changed that it reads when it starts.
          ...(project.sourceType === 'folder' && !selectedService.image && (!input.builtImage || input.builtImage.prepare) ? { fingerprint: await this.describeSettings(project, services, selectedService).catch(() => null) } : {}),
          applied: await this.describeApplied(project, services, selectedService).catch(() => null),
          runtime,
          service: {
            name: selectedService.name,
            kind: selectedService.kind,
            sourceRoot: selectedService.sourceRoot,
            exposure: selectedService.exposure
          },
          services
        }
      });
    } catch (error) {
      if (violatesConstraint(error, UNIQUE_VIOLATION, 'deployments_project_service_single_active_idx')) {
        throw new DeploymentAlreadyActiveError(selectedService.name);
      }

      if (violatesConstraint(error, FOREIGN_KEY_VIOLATION, 'deployments_project_id_projects_id_fk')) {
        throw new ProjectNotFoundError();
      }

      throw error;
    }

    if (!deployment) {
      throw new DeploymentAlreadyActiveError(selectedService.name);
    }

    let payload: DeploymentJobPayload;
    try {
      const envVars = await this.environmentRepository.listByProject(project.id);
      const decryptedEnv = Object.fromEntries(
        envVars.map((item) => [item.key, this.cryptoService.decrypt(item.encryptedValue)])
      );
      const source = await this.resolveSource(project, input, selectedService);
      const claimedHosts = await this.projectDomainsRepository.listDomains(project.id);
      const managedDatabaseEnv = await this.projectDatabasesService.listInjectedEnvironmentForProjectService({
        projectId: project.id,
        serviceName: selectedService.name
      });
      const discoveryEnv = createProjectServiceDiscoveryEnv({
        projectSlug: project.slug,
        services,
        selectedService,
        defaultContainerPort: env.DEPLOYMENT_DEFAULT_CONTAINER_PORT
      });
      const publicRouteHosts = isPublicWebServiceTarget(selectedService)
        ? buildPublicRouteHosts({
            projectSlug: project.slug,
            claimedHosts: claimedHosts.map((domain) => domain.host)
          })
        : [];

      const gitAccessToken = source.type === 'git'
        ? await this.githubTokenProvider.getInstallationForProject(project.githubInstallationId ?? null)
        : null;

      payload = {
        deploymentId: deployment.id,
        projectId: project.id,
        projectSlug: project.slug,
        projectName: project.name,
        correlationId: input.correlationId,
        source,
        serviceName: selectedService.name,
        serviceKind: selectedService.kind,
        serviceSourceRoot: selectedService.sourceRoot,
        serviceExposure: selectedService.exposure,
        publicRouteHosts,
        ...(selectedService.build ? { build: selectedService.build } : {}),
        ...(selectedService.volumes?.length ? { volumes: selectedService.volumes } : {}),
        ...(isOwnRedis(selectedService) ? { command: REDIS_COMMAND } : {}),
        ...(input.noCache ? { noCache: true } : {}),
        // Encrypted here and decrypted by the worker, so secrets are never readable in the queue.
        sealedSecrets: sealJson(env.ENCRYPTION_KEY, {
          env: { ...discoveryEnv, ...managedDatabaseEnv, ...decryptedEnv },
          ...(gitAccessToken ? { gitAccessToken } : {})
        } satisfies DeploymentJobSecrets),
        runtime
      };
    } catch (error) {
      await this.markFailedBestEffort(deployment.id, 'DEPLOYMENT_ENV_RESOLUTION_FAILED', error);
      throw error;
    }

    try {
      const job = await this.deploymentQueue.enqueue(payload);

      return {
        ...deployment,
        queueJobId: job.id
      };
    } catch (error) {
      await this.markFailedBestEffort(deployment.id, 'DEPLOYMENT_QUEUE_ENQUEUE_FAILED', error);

      throw new DeploymentQueueUnavailableError();
    }
  }

  /** Changes with everything besides the files that decides what a new version would be. */
  private async describeSettings(project: ProjectRow, services: ProjectServiceDefinition[], service: ProjectServiceDefinition) {
    const [settings, databases, domains] = await Promise.all([
      this.environmentRepository.listByProject(project.id),
      this.projectDatabasesService.listInjectedEnvironmentForProjectService({ projectId: project.id, serviceName: service.name }),
      this.projectDomainsRepository.listDomains(project.id)
    ]);
    // Only a keyed hash is stored, because passwords are part of it.
    return createHmac('sha256', env.ENCRYPTION_KEY).update(JSON.stringify([
      service, services, project.slug,
      settings.map((item) => [item.key, item.encryptedValue]).sort(),
      Object.entries(databases).sort(),
      // Its own address is only recorded after the first start, which is no change.
      [...new Set([createDefaultProjectDomainHost(project.slug), ...domains.map((domain) => domain.host)])].sort()
    ])).digest('hex');
  }

  /**
   * The settings a version starts with, in two parts: those that are built into it, and those that it reads
   * when it starts. Only keyed hashes are stored, because passwords are part of them.
   */
  private async describeApplied(project: ProjectRow, services: ProjectServiceDefinition[], service: ProjectServiceDefinition) {
    const [rows, databases] = await Promise.all([
      this.environmentRepository.listByProject(project.id),
      this.projectDatabasesService.listInjectedEnvironmentForProjectService({ projectId: project.id, serviceName: service.name })
    ]);
    const values = { ...databases, ...Object.fromEntries(rows.map((row) => [row.key, this.cryptoService.decrypt(row.encryptedValue)])) };
    const discovery = createProjectServiceDiscoveryEnv({ projectSlug: project.slug, services, selectedService: service, defaultContainerPort: env.DEPLOYMENT_DEFAULT_CONTAINER_PORT });
    // A finished website reads nothing any more: what it knows was put in while it was built. A ready-made
    // image of the project, such as its Redis server, has no use for the settings at all.
    const isStatic = service.build?.kind === 'static';
    const settings: Array<[string, string]> = service.image ? [] : Object.entries({ ...(isStatic ? {} : discovery), ...values }).sort();
    const { releaseCommand, healthCheckPath, ...build } = service.build ?? {};
    const isBuiltIn = ([key]: [string, string]) => isStatic || PUBLIC_SETTING.test(key);
    const hash = (value: unknown) => createHmac('sha256', env.ENCRYPTION_KEY).update(JSON.stringify(value)).digest('hex');
    return {
      build: hash([service.image ?? [project.sourceType, project.sourceImage, project.gitRepositoryUrl, project.defaultBranch, service.sourceRoot, build],
        service.runtime?.containerPort, service.volumes ?? [], settings.filter(isBuiltIn)]),
      start: hash([service.kind, service.exposure, service.runtime ?? null, releaseCommand, healthCheckPath, settings.filter((entry) => !isBuiltIn(entry))])
    };
  }

  /** What the running versions do not use yet, for each service that needs something. */
  private async findWaitingServices(project: ProjectRow) {
    const services = normalizeProjectServices(project.services);
    const waiting = new Map<string, Exclude<WaitingChanges, 'none'>>();
    const current = await Promise.all(services.map((service) => this.deploymentsRepository.findCurrentByService(project.id, service.name)));
    // Nothing waits for an application that is stopped or was never started. Starting it is the next step then.
    if (!current.some((version) => version?.status === 'running')) {
      return waiting;
    }

    for (const [index, service] of services.entries()) {
      const version = current[index];
      if (!version) {
        waiting.set(service.name, 'rebuild');
        continue;
      }
      if (version.status !== 'running') {
        continue;
      }
      const metadata = this.normalizeMetadata(version.metadata);
      const applied = metadata.applied as { build: string; start: string } | null | undefined;
      const now = await this.describeApplied(project, services, service);
      if (applied) {
        if (applied.build !== now.build) waiting.set(service.name, 'rebuild');
        else if (applied.start !== now.start) waiting.set(service.name, 'restart');
      } else if (!service.image) {
        // Deployed before versions knew their settings. Only later changes of single values can be recognised.
        const changed = (await this.environmentRepository.listByProject(project.id)).filter((row) => row.updatedAt > version.createdAt);
        if (changed.length > 0) waiting.set(service.name, service.build?.kind === 'static' || changed.some((row) => PUBLIC_SETTING.test(row.key)) ? 'rebuild' : 'restart');
      }
    }
    // A service that was taken out of the configuration ends when a new version of another one starts.
    if (waiting.size === 0 && (await this.deploymentsRepository.listRunningServiceNames(project.id)).some((name) => !services.some((service) => service.name === name))) {
      waiting.set(services[0]!.name, 'restart');
    }
    return waiting;
  }

  async describeWaitingChanges(projectId: string): Promise<WaitingChanges> {
    const project = await this.projectsRepository.findById(projectId);
    const waiting = project ? [...(await this.findWaitingServices(project)).values()] : [];
    return waiting.includes('rebuild') ? 'rebuild' : waiting.length > 0 ? 'restart' : 'none';
  }

  /** Brings every waiting change into effect, and only builds what cannot do without. */
  async applyWaitingChanges(input: { projectId: string; correlationId: string }) {
    const project = await this.projectsRepository.findById(input.projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const applied: Array<{ serviceName: string; how: WaitingChanges }> = [];
    for (const [serviceName, needs] of await this.findWaitingServices(project)) {
      const current = await this.deploymentsRepository.findCurrentByService(project.id, serviceName);
      try {
        if (needs === 'restart' && current?.imageTag) {
          await this.deployStoredVersion({ ...current, imageTag: current.imageTag }, input, 'settings-of-now');
        } else {
          await this.createDeployment({ projectId: project.id, correlationId: input.correlationId, serviceName, ...(current?.sourceSnapshotId ? { sourceSnapshotId: current.sourceSnapshotId } : {}) });
        }
        applied.push({ serviceName, how: needs });
      } catch (error) {
        if (!(error instanceof DeploymentAlreadyActiveError)) throw error;
      }
    }
    return { services: applied };
  }

  /** Whether everything in the project already runs, with exactly these files and the settings of now. */
  async runsAlready(projectId: string, contentHash: string): Promise<boolean> {
    const project = await this.projectsRepository.findById(projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const services = normalizeProjectServices(project.services);
    const deployments = await this.deploymentsRepository.findByProject(projectId);
    for (const service of services) {
      const versions = deployments.filter((deployment) => deployment.serviceName === service.name);
      const running = versions.find((deployment) => deployment.status === 'running');
      if (!running || versions.some((deployment) => deployment.status === 'queued' || deployment.status === 'building')) {
        return false;
      }
      const metadata = this.normalizeMetadata(running.metadata);
      if (service.image) {
        if (metadata.imageService !== describeImageService(service)) return false;
        continue;
      }
      if (!running.sourceSnapshotId
        || metadata.fingerprint !== await this.describeSettings(project, services, service)
        || await this.deploymentsRepository.findSnapshotHash(running.sourceSnapshotId) !== contentHash) {
        return false;
      }
    }
    return true;
  }

  /** One version of any project. Its project says who may see it. */
  findDeployment(deploymentId: string) {
    return this.deploymentsRepository.findByIdOnly(deploymentId);
  }

  /** The newest ones. The list would otherwise grow with every update, for ever. */
  listDeployments(projectId: string) {
    return this.deploymentsRepository.findByProject(projectId, LISTED_DEPLOYMENTS);
  }

  async deployAllServices(input: {
    projectId: string;
    correlationId: string;
    commitSha?: string;
    branch?: string;
    sourceSnapshotId?: string;
    noCache?: boolean;
  }) {
    const project = await this.projectsRepository.findById(input.projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const services = normalizeProjectServices(project.services);
    // Written down, so that a later update can tell whether the files are still the same.
    const sourceSnapshotId = input.sourceSnapshotId
      ?? (project.sourceType === 'folder' ? (await this.deploymentsRepository.findLatestReadySnapshot(project.id))?.id : undefined);
    const results: Array<{
      serviceName: string;
      status: 'created' | 'skipped';
      deployment?: Record<string, unknown>;
      reason?: string;
    }> = [];

    const current = services.some((service) => service.image) ? await this.deploymentsRepository.findByProject(input.projectId) : [];
    for (const service of services) {
      // A new version of the project is no reason to interrupt its Redis server.
      if (service.image && !input.noCache && current.some((deployment) =>
        deployment.serviceName === service.name && deployment.status === 'running' && this.normalizeMetadata(deployment.metadata).imageService === describeImageService(service))) {
        results.push({ serviceName: service.name, status: 'skipped', reason: 'Already running and unchanged' });
        continue;
      }
      try {
        const deployment = await this.createDeployment({
          projectId: input.projectId,
          correlationId: input.correlationId,
          serviceName: service.name,
          commitSha: input.commitSha,
          branch: input.branch,
          sourceSnapshotId,
          noCache: input.noCache
        });
        results.push({ serviceName: service.name, status: 'created', deployment });
      } catch (error) {
        if (error instanceof DeploymentAlreadyActiveError) {
          results.push({ serviceName: service.name, status: 'skipped', reason: 'already_active' });
        } else {
          throw error;
        }
      }
    }

    return results;
  }

  async cancelDeployment(input: {
    projectId: string;
    deploymentId: string;
    correlationId: string;
  }) {
    const deployment = await this.deploymentsRepository.findById(input.projectId, input.deploymentId);
    if (!deployment) {
      throw new DeploymentNotFoundError();
    }

    if (deployment.status === 'failed' || deployment.status === 'stopped' || deployment.status === 'superseded') {
      throw new DeploymentCancellationNotAllowedError(deployment.status);
    }

    if (deployment.status === 'running') {
      await this.runtime.stop(deployment.id);
      await this.appendLogBestEffort({
        deploymentId: deployment.id,
        level: 'info',
        message: 'The application was stopped.'
      });

      return {
        deploymentId: deployment.id,
        status: 'stopped' as const,
        cancellation: 'completed'
      };
    }

    const metadata = this.normalizeMetadata(deployment.metadata);
    await this.deploymentsRepository.markCancellationRequested({
      deploymentId: deployment.id,
      metadata,
      requestedByCorrelationId: input.correlationId
    });

    if (deployment.status === 'queued') {
      let removed = false;

      try {
        removed = await this.deploymentQueue.cancelQueuedDeployment(deployment.id);
      } catch {
        removed = false;
      }

      if (removed) {
        try {
          await this.deploymentsRepository.markStopped(deployment.id);
        } catch (error) {
          await this.markFailedBestEffort(deployment.id, 'DEPLOYMENT_CANCEL_FINALIZATION_FAILED', error);
          throw error;
        }

        await this.appendLogBestEffort({
          deploymentId: deployment.id,
          level: 'warn',
          message: `Deployment cancelled before execution (correlation ${input.correlationId}).`
        });

        return {
          deploymentId: deployment.id,
          status: 'stopped' as const,
          cancellation: 'completed'
        };
      }
    }

    await this.appendLogBestEffort({
      deploymentId: deployment.id,
      level: 'warn',
      message: `Deployment cancellation requested; worker will stop before activation (correlation ${input.correlationId}).`
    });

    return {
      deploymentId: deployment.id,
      status: deployment.status,
      cancellation: 'requested'
    };
  }

  private normalizeMetadata(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return value as Record<string, unknown>;
  }

  private async appendLogBestEffort(input: {
    deploymentId: string;
    level: 'info' | 'warn' | 'error';
    message: string;
  }) {
    try {
      await this.deploymentsRepository.appendLog(input);
    } catch {
      // best-effort audit trail; the cancellation state change has already been persisted
    }
  }

  async redeployFromDeployment(input: {
    projectId: string;
    deploymentId: string;
    correlationId: string;
    noCache?: boolean;
  }) {
    const source = await this.deploymentsRepository.findById(input.projectId, input.deploymentId);
    if (!source) {
      throw new DeploymentNotFoundError();
    }

    return this.createDeployment({
      projectId: input.projectId,
      correlationId: input.correlationId,
      commitSha: source.commitSha ?? undefined,
      branch: source.branch ?? undefined,
      sourceSnapshotId: source.sourceSnapshotId,
      serviceName: source.serviceName,
      noCache: input.noCache,
      metadata: { redeployedFrom: source.id }
    });
  }

  /**
   * Brings back an earlier version by starting the image that was built for it. The current
   * version keeps running until the earlier one answers.
   */
  async rollbackToDeployment(input: {
    projectId: string;
    deploymentId: string;
    correlationId: string;
  }) {
    const source = await this.deploymentsRepository.findById(input.projectId, input.deploymentId);
    if (!source) {
      throw new DeploymentNotFoundError();
    }

    const current = await this.deploymentsRepository.findCurrentByService(input.projectId, source.serviceName);
    if (current?.id === source.id || source.status === 'queued' || source.status === 'building') {
      throw new DeploymentRollbackNotAllowedError('current');
    }
    if (!source.imageTag) {
      throw new DeploymentRollbackNotAllowedError('unavailable');
    }

    return this.deployStoredVersion({ ...source, imageTag: source.imageTag }, input);
  }

  /** Starts the stored image of a version in a new container. Nothing is built. */
  private deployStoredVersion(
    source: StoredVersion & { imageTag: string }, input: { projectId: string; correlationId: string }, runtime: 'settings-of-then' | 'settings-of-now' = 'settings-of-then'
  ) {
    const metadata = this.normalizeMetadata(source.metadata);

    return this.createDeployment({
      projectId: input.projectId,
      correlationId: input.correlationId,
      commitSha: source.commitSha ?? undefined,
      branch: source.branch ?? undefined,
      sourceSnapshotId: source.sourceSnapshotId,
      serviceName: source.serviceName,
      ...(runtime === 'settings-of-then' ? { runtime: metadata.runtime as CreateDeploymentInput['runtime'] } : {}),
      builtImage: { imageTag: source.imageTag, fromDeploymentId: source.id, ...(runtime === 'settings-of-now' ? { prepare: true } : {}) },
      metadata: runtime === 'settings-of-then' ? { rolledBackFrom: source.id } : { settingsAppliedTo: source.id }
    });
  }

  /** Starts, stops or restarts the current version of every service, or of one service. */
  async controlServices(input: { projectId: string; action: 'start' | 'stop' | 'restart'; serviceName?: string }) {
    const project = await this.projectsRepository.findById(input.projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const services = normalizeProjectServices(project.services).map((service) => service.name)
      .filter((name) => !input.serviceName || name === input.serviceName);
    if (services.length === 0) {
      throw new InvalidProjectServiceError(input.serviceName ?? 'unknown');
    }
    if (input.action === 'stop' && !input.serviceName) {
      // A service that was removed or renamed in the configuration runs until the next update.
      const running = (await this.deploymentsRepository.findByProject(project.id)).filter((deployment) => deployment.status === 'running');
      services.push(...running.map((deployment) => deployment.serviceName).filter((name) => !services.includes(name)));
    }

    const affected: string[] = [];
    for (const service of services) {
      const current = await this.deploymentsRepository.findCurrentByService(project.id, service);
      if (!current || (input.action === 'stop' && current.status !== 'running') || (input.action === 'start' && current.status === 'running')) {
        continue;
      }
      try {
        await this.runtime[input.action](current.id);
      } catch (error) {
        // The container of a stopped application is gone after uninstalling and installing again,
        // but its version is still stored.
        if (input.action === 'stop' || !current.imageTag || !(error instanceof RuntimeActionRejectedError) || error.code !== 'APP_NOT_AVAILABLE') {
          throw error;
        }
        await this.deployStoredVersion({ ...current, imageTag: current.imageTag }, { projectId: project.id, correlationId: `start-${current.id}` });
      }
      affected.push(service);
    }

    return { services: affected };
  }

  getRuntimeOverview() {
    return this.runtime.getOverview();
  }

  async readRuntimeLogs(input: { projectId: string; serviceName?: string; tail: number; since?: number; previous?: boolean }) {
    const project = await this.projectsRepository.findById(input.projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    const service = resolveProjectService(normalizeProjectServices(project.services), input.serviceName);
    if (!service) {
      throw new InvalidProjectServiceError(input.serviceName ?? 'unknown');
    }

    if (input.previous) {
      const saved = await this.deploymentsRepository.findSavedLogs(project.id, service.name);
      return { serviceName: service.name, deploymentId: saved?.deploymentId ?? null, lines: saved ? parseLogs(saved.content).slice(-input.tail) : [] };
    }
    const current = await this.deploymentsRepository.findCurrentByService(project.id, service.name);
    if (!current) {
      return { serviceName: service.name, deploymentId: null, lines: [] };
    }

    return {
      serviceName: service.name,
      deploymentId: current.id,
      lines: await this.runtime.readLogs(current.id, { tail: input.tail, since: input.since })
    };
  }

  private async resolveSource(
    project: ProjectRow,
    input: CreateDeploymentRequest,
    service: ProjectServiceDefinition
  ): Promise<DeploymentSource> {
    if (input.builtImage) {
      return { type: 'built-image', ...input.builtImage };
    }
    if (service.image) {
      return { type: 'image', image: service.image };
    }

    if (project.sourceType === 'image') {
      if (!project.sourceImage) {
        throw new ProjectSourceMissingError('Enter a Docker image under Settings, Source.');
      }
      return { type: 'image', image: project.sourceImage };
    }

    if (project.sourceType === 'folder') {
      const snapshotId = input.sourceSnapshotId
        ?? (await this.deploymentsRepository.findLatestReadySnapshot(project.id))?.id;
      if (!snapshotId) {
        throw new ProjectSourceMissingError('There is no copy of the project folder yet. Deploy from the folder first.');
      }
      return { type: 'folder', snapshotId };
    }

    if (!project.gitRepositoryUrl) {
      throw new ProjectSourceMissingError('Enter the address of a Git repository under Settings, Source.');
    }
    return {
      type: 'git',
      repositoryUrl: project.gitRepositoryUrl,
      branch: input.branch ?? project.defaultBranch,
      ...(input.commitSha ? { commitSha: input.commitSha } : {})
    };
  }

  private async markFailedBestEffort(deploymentId: string, prefix: string, error: unknown) {
    const message = error instanceof Error ? error.message : String(error);

    try {
      await this.deploymentsRepository.markFailed(
        deploymentId,
        `${prefix}: ${message}`
      );
    } catch {
      // best-effort state correction; preserve the stable API/domain error for the original failure
    }
  }
}
