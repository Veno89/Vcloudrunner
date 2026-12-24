import Docker from 'dockerode';

import { env } from './config/env.js';
import { logger } from './logger/logger.js';
import { AccessStateReader } from './services/access-state.js';
import { AppNetworks } from './services/app-networks.js';
import { BackupTasks } from './services/backup/backup-tasks.js';
import { DatabaseCopies } from './services/backup/database-copies.js';
import { FileCopies } from './services/backup/file-copies.js';
import { createDeploymentEventSink } from './services/deployment-event-sink.factory.js';
import { DatabaseTls } from './services/database-tls.js';
import { DeploymentRunner } from './services/deployment-runner.js';
import { createDeploymentStateQueryable } from './services/deployment-state-queryable.factory.js';
import { createDeploymentStateRepository } from './services/deployment-state.repository.factory.js';
import { createDeploymentStateService } from './services/deployment-state.service.factory.js';
import { readBranchHead } from './services/git.js';
import { CaddyIngressManager } from './services/ingress/caddy-ingress-manager.js';
import { runProcess } from './services/process-runner.js';
import { createInternalApi } from './services/internal-api.js';
import { ReadinessProbe } from './services/readiness-probe.js';
import { RuntimeControl } from './services/runtime-control.js';
import { RuntimeReconciler } from './services/runtime-reconciler.js';
import { DockerContainerRuntimeManager } from './services/runtime/docker-container-runtime-manager.js';
import { DockerImageBuilder } from './services/runtime/docker-image-builder.js';
import { ResourceHistory } from './services/resource-history.js';
import { StorageMaintenance } from './services/storage-maintenance.js';
import { VersionRetention } from './services/version-retention.js';
import { createDeploymentJobProcessor } from './workers/deployment-job-processor.js';

const PROXY_CHECK_MS = 2_500;
const REMOVAL_GRACE_MS = 5 * 60_000;

/** Creates every service of the worker once and connects them. */
export function composeWorker() {
  const docker = new Docker({ socketPath: env.DOCKER_SOCKET_PATH });
  const pool = createDeploymentStateQueryable();
  const repository = createDeploymentStateRepository(pool);
  const stateService = createDeploymentStateService({ pool });

  const runtime = new DockerContainerRuntimeManager(docker);
  const networks = new AppNetworks(runtime, (projectId) => repository.usesPlatformDatabase(projectId));
  const readiness = new ReadinessProbe(runtime, networks);
  const imageBuilder = new DockerImageBuilder();
  const ingress = new CaddyIngressManager(() => repository.listAppRoutes());
  const databaseTls = new DatabaseTls(runtime, env.TLS_DIR);
  const runner = new DeploymentRunner(imageBuilder, runtime, networks, readiness, databaseTls);
  const retention = new VersionRetention(repository, imageBuilder, runtime, networks, docker);
  const control = new RuntimeControl(repository, runtime, networks, readiness, ingress, docker, new AccessStateReader(docker, runtime));
  const storage = new StorageMaintenance(docker, repository, imageBuilder, networks);
  const history = new ResourceHistory(() => control.sampleProjects(), (samples, keepDays) => repository.addResourceSamples(samples, keepDays));
  const fileCopies = new FileCopies(docker, runtime);
  const backups = new BackupTasks(new DatabaseCopies(docker, runtime), fileCopies);
  const beingRemoved = new Set<string>();
  const reconciler = new RuntimeReconciler(
    {
      listDeploymentContainers: () => repository.listDeploymentContainers(),
      listActiveDeploymentIds: () => repository.listActiveDeploymentIds(),
      listBusyServices: () => repository.listBusyServices(),
      markFailed: (deploymentId, message, code) => stateService.markFailed(deploymentId, message, code)
    },
    runtime,
    networks,
    ingress,
    logger,
    fileCopies.paused,
    beingRemoved
  );

  const reconcile = async () => {
    const databaseServer = await networks.findDatabaseContainer();
    if (databaseServer && await databaseTls.apply(databaseServer)) {
      logger.info('the application database server has a new certificate');
    }
    const result = await reconciler.reconcile();
    for (const housekeeping of [history.recordIfDue(), storage.cleanUpDaily()]) {
      await housekeeping.catch((error: unknown) => {
        logger.warn('housekeeping failed', { message: error instanceof Error ? error.message : String(error) });
      });
    }
    return result;
  };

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
    stateService,
    reconcile,
    watchProxy,
    processDeployment: createDeploymentJobProcessor({
      runtimeExecutor: runner,
      stateService,
      ingressManager: ingress,
      logger,
      eventSink: createDeploymentEventSink(),
      afterActivation: (job) => retention.removeExpiredVersions(job.projectId, job.serviceName ?? 'app')
    }),
    internalApi: createInternalApi({
      control,
      storage,
      backups,
      readGitHead: (input) => readBranchHead(runProcess, input),
      syncRoutes: () => ingress.syncRoutes(),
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
