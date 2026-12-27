import { QUEUE_NAMES } from '@vcloudrunner/shared-types';
import { Queue } from 'bullmq';
import Docker from 'dockerode';

import { env } from './config/env.js';
import { logger } from './logger/logger.js';
import { parseRedisConnectionOptions } from './queue/redis.js';
import { AccessStateReader } from './services/access-state.js';
import { AppNetworks } from './services/app-networks.js';
import { BackupTasks } from './services/backup/backup-tasks.js';
import { DatabaseCopies } from './services/backup/database-copies.js';
import { FileCopies } from './services/backup/file-copies.js';
import { createDatabasePool } from './services/database-pool.js';
import { DatabaseTls } from './services/database-tls.js';
import { DeploymentRunner } from './services/deployment-runner.js';
import { DeploymentStateRepository } from './services/deployment-state.repository.js';
import { DeploymentStateService } from './services/deployment-state.service.js';
import { readBranchHead } from './services/git.js';
import { CaddyIngressManager } from './services/ingress/caddy-ingress-manager.js';
import { runProcess } from './services/process-runner.js';
import { createInternalApi } from './services/internal-api.js';
import { NetworkWall, applyWithHelper } from './services/network-wall.js';
import { ReadinessProbe } from './services/readiness-probe.js';
import { createRegularCheck } from './services/regular-check.js';
import { RuntimeControl } from './services/runtime-control.js';
import { RuntimeReconciler } from './services/runtime-reconciler.js';
import { DockerContainerRuntimeManager } from './services/runtime/docker-container-runtime-manager.js';
import { DockerImageBuilder } from './services/runtime/docker-image-builder.js';
import { ResourceHistory } from './services/resource-history.js';
import { StorageMaintenance } from './services/storage-maintenance.js';
import { VersionRetention } from './services/version-retention.js';
import { createDeploymentJobProcessor } from './workers/deployment-job-processor.js';

const WAITING_OR_WORKING = new Set(['waiting', 'prioritized', 'delayed', 'active']);
const PROXY_CHECK_MS = 2_500;
const REMOVAL_GRACE_MS = 5 * 60_000;

/** Creates every service of the worker once and connects them. */
export function composeWorker() {
  const docker = new Docker({ socketPath: env.DOCKER_SOCKET_PATH });
  const repository = new DeploymentStateRepository(createDatabasePool());
  const queue = new Queue(QUEUE_NAMES.deployment, { connection: parseRedisConnectionOptions(env.REDIS_URL) });
  queue.on('error', (error) => logger.warn('lost the connection to the queue', { message: error.message }));
  const stateService = new DeploymentStateService(repository, async (deploymentId) => WAITING_OR_WORKING.has(await queue.getJobState(deploymentId)));

  const runtime = new DockerContainerRuntimeManager(docker);
  const networks = new AppNetworks(runtime, (projectId) => repository.usesPlatformDatabase(projectId));
  const wall = new NetworkWall(runtime, () => repository.listProjectsThatReachHome(), applyWithHelper(docker, runtime));
  const readiness = new ReadinessProbe(runtime, networks);
  const imageBuilder = new DockerImageBuilder();
  const ingress = new CaddyIngressManager(() => repository.listAppRoutes());
  const databaseTls = new DatabaseTls(runtime, env.TLS_DIR);
  const runner = new DeploymentRunner(imageBuilder, runtime, networks, readiness, databaseTls, undefined, (deploymentId, text) => repository.saveLogs(deploymentId, text));
  const retention = new VersionRetention(repository, imageBuilder, runtime, networks, docker);
  const control = new RuntimeControl(repository, runtime, networks, readiness, ingress, docker, new AccessStateReader(docker, runtime, () => wall.stands));
  const storage = new StorageMaintenance(docker, repository, imageBuilder, networks);
  const history = new ResourceHistory(() => control.sampleProjects(), (samples, keepDays) => repository.addResourceSamples(samples, keepDays));
  const fileCopies = new FileCopies(docker, runtime);
  const databaseCopies = new DatabaseCopies(docker, runtime);
  const backups = new BackupTasks(databaseCopies, fileCopies);
  const beingRemoved = new Set<string>();
  const reconciler = new RuntimeReconciler(
    {
      listDeploymentContainers: () => repository.listDeploymentContainers(),
      findDeploymentContainer: (deploymentId) => repository.findDeploymentContainer(deploymentId),
      listActiveDeploymentIds: () => repository.listActiveDeploymentIds(),
      listBusyServices: () => repository.listBusyServices(),
      markFailed: (deploymentId, message, code) => stateService.markFailed(deploymentId, message, code)
    },
    runtime,
    networks,
    ingress,
    logger,
    fileCopies.paused,
    beingRemoved,
    control.starting
  );

  const reconcile = createRegularCheck({
    keepOutOfHome: () => wall.keepCurrent(),
    reconcile: () => reconciler.reconcile(),
    renewDatabaseCertificate: async () => {
      const databaseServer = await networks.findDatabaseContainer();
      return databaseServer !== null && databaseTls.keepCurrent(databaseServer);
    },
    housekeeping: [() => history.recordIfDue(), () => storage.cleanUpDaily()],
    logger
  });

  /** Repairs the addresses soon after the proxy was restarted, instead of at the next full check. */
  const watchProxy = () => {
    const timer = setInterval(() => {
      ingress.hasLostRoutes()
        .then((lost) => (lost ? reconcile() : undefined))
        .catch((error: unknown) => logger.warn('addresses could not be restored yet', { message: error instanceof Error ? error.message : String(error) }));
    }, PROXY_CHECK_MS);
    return () => clearInterval(timer);
  };

  return {
    closeQueue: () => queue.close(),
    stateService,
    reconcile,
    watchProxy,
    processDeployment: createDeploymentJobProcessor({
      runtimeExecutor: runner,
      stateService,
      ingressManager: ingress,
      logger,
      afterActivation: async (job) => {
        const removed = await repository.retireRemovedServices(job.projectId);
        if (removed.length > 0) {
          logger.info('services that the configuration no longer has are being removed', { projectId: job.projectId, services: removed });
          await reconcile();
        }
        await retention.removeExpiredVersions(job.projectId, job.serviceName ?? 'app');
      }
    }),
    internalApi: createInternalApi({
      control,
      storage,
      databases: databaseCopies,
      files: fileCopies,
      backups,
      analyzeRepository: (input) => imageBuilder.analyzeRepository(input),
      readGitHead: (input) => readBranchHead(runProcess, input),
      syncRoutes: async () => {
        await ingress.syncRoutes();
        // The next regular check tries again, and the page about access shows when it does not stand.
        await wall.keepCurrent().catch((error: unknown) => logger.warn('the wall to the home network could not be changed', { message: error instanceof Error ? error.message : String(error) }));
      },
      removeProject: async (projectId, options) => {
        beingRemoved.add(projectId);
        try {
          await retention.removeProject(projectId, options);
        } catch (error) {
          beingRemoved.delete(projectId);
          throw error;
        }
        // The API deletes the project itself right after this. Should that fail, it is repaired later.
        setTimeout(() => beingRemoved.delete(projectId), REMOVAL_GRACE_MS).unref();
        await ingress.syncRoutes();
      },
      logger
    })
  };
}
