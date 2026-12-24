import { UnrecoverableError } from 'bullmq';
import {
  createLineCleaner,
  isPublicWebServiceTarget,
  secretValuesOf,
  type DeploymentJobPayload,
  type DeploymentJobSecrets,
  type DeploymentStage
} from '@vcloudrunner/shared-types';
import { openJson } from '@vcloudrunner/shared-types/sealed';

import { env } from '../config/env.js';
import type { DeploymentEventSink } from '../services/deployment-event-sink.js';
import type { DeploymentEvent } from '../services/deployment-events.js';
import { DeploymentLogWriter } from '../services/deployment-log-writer.js';
import type { IngressManager } from '../services/ingress/ingress-manager.js';
import { buildLocalAppUrl } from '../services/public-url.js';
import type { RuntimeExecutionResult, RuntimeExecutor } from '../services/runtime/runtime-executor.js';
import { DeploymentFailure, classifyDeploymentFailure } from './deployment-errors.js';

export interface DeploymentJobLike {
  data: DeploymentJobPayload;
  id?: string | number;
  attemptsMade: number;
  opts: { attempts?: number };
}

export interface StateServiceLike {
  isCancellationRequested(deploymentId: string): Promise<boolean>;
  markBuilding(deploymentId: string): Promise<void>;
  markStage(deploymentId: string, stage: DeploymentStage): Promise<void>;
  markRunning(input: {
    deploymentId: string;
    projectId: string;
    projectSlug: string;
    containerId: string;
    imageTag: string;
    internalPort: number;
    runtimeUrl: string | null;
    routeHosts?: string[];
  }): Promise<void>;
  markStopped(deploymentId: string, message: string): Promise<void>;
  markFailed(deploymentId: string, message: string, code?: string): Promise<void>;
  appendLogs(deploymentId: string, lines: Array<{ level: string; message: string }>): Promise<void>;
}

export interface LoggerLike {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;
}

export interface DeploymentJobProcessorDependencies {
  runtimeExecutor: RuntimeExecutor;
  stateService: StateServiceLike;
  ingressManager: IngressManager;
  logger: LoggerLike;
  eventSink: DeploymentEventSink;
  /** Runs after a version went live, for example to remove versions nobody can go back to. */
  afterActivation?(job: DeploymentJobPayload): Promise<void>;
  cancellationPollMs?: number;
}

const DEFAULT_CANCELLATION_POLL_MS = 1_500;

class DeploymentCancelled extends Error {}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function routeHostsFor(job: DeploymentJobPayload) {
  const defaultHost = `${job.projectSlug}.${env.PLATFORM_DOMAIN}`;
  const additional = (job.publicRouteHosts ?? []).map((host) => host.trim()).filter((host) => host.length > 0);
  return [...new Set([defaultHost, ...additional])];
}

/**
 * Takes one deployment from the queue to a running application. The current version keeps serving
 * until the new one has answered; every failure before that point leaves it untouched.
 */
export function createDeploymentJobProcessor(dependencies: DeploymentJobProcessorDependencies) {
  const { runtimeExecutor, stateService, ingressManager, logger, eventSink } = dependencies;

  const emit = (job: DeploymentJobPayload, type: DeploymentEvent['type'], details?: Record<string, unknown>) => {
    try {
      eventSink.emit({
        type,
        deploymentId: job.deploymentId,
        projectId: job.projectId,
        projectSlug: job.projectSlug,
        correlationId: job.correlationId ?? 'unknown',
        timestamp: new Date().toISOString(),
        ...(details ? { details } : {})
      } as DeploymentEvent);
    } catch (error) {
      logger.warn('deployment event was not delivered', { deploymentId: job.deploymentId, type, message: getErrorMessage(error) });
    }
  };

  /** Aborts the running work when a person cancels or the time limit passes. */
  const watch = (deploymentId: string) => {
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort(new DeploymentFailure(
        'DEPLOYMENT_TIMEOUT',
        `The deployment took longer than ${Math.round(env.DEPLOYMENT_EXECUTION_TIMEOUT_MS / 60_000)} minutes and was stopped.`,
        false
      ));
    }, env.DEPLOYMENT_EXECUTION_TIMEOUT_MS);
    let checking = false;
    const poll = setInterval(() => {
      if (checking) {
        return;
      }
      checking = true;
      stateService.isCancellationRequested(deploymentId)
        .then((requested) => requested && controller.abort(new DeploymentCancelled('cancelled')))
        .catch(() => undefined)
        .finally(() => { checking = false; });
    }, dependencies.cancellationPollMs ?? DEFAULT_CANCELLATION_POLL_MS);

    return {
      signal: controller.signal,
      stop() {
        clearTimeout(timeout);
        clearInterval(poll);
      }
    };
  };

  const finishCancelled = async (job: DeploymentJobPayload) => {
    await stateService.markStopped(job.deploymentId, 'Deployment cancelled.');
    emit(job, 'deployment.cancelled');
    logger.info('deployment cancelled', { deploymentId: job.deploymentId });
  };

  return async (queueJob: DeploymentJobLike) => {
    const job = queueJob.data;
    const attempt = queueJob.attemptsMade + 1;
    const attemptsLeft = Math.max(0, (queueJob.opts.attempts ?? 1) - attempt);

    if (await stateService.isCancellationRequested(job.deploymentId)) {
      await finishCancelled(job);
      return;
    }

    logger.info('deployment started', { deploymentId: job.deploymentId, correlationId: job.correlationId, attempt });
    await stateService.markBuilding(job.deploymentId);
    emit(job, 'deployment.building');

    let secrets: DeploymentJobSecrets = { env: {} };
    let cleaner = createLineCleaner([]);
    let live: RuntimeExecutionResult | null = null;
    let activated = false;
    let switched = false;
    const log = new DeploymentLogWriter(stateService, job.deploymentId, (line) => cleaner(line));
    const watcher = watch(job.deploymentId);
    let stage: DeploymentStage | null = null;

    try {
      secrets = openJson<DeploymentJobSecrets>(env.ENCRYPTION_KEY, job.sealedSecrets);
      cleaner = createLineCleaner([...secretValuesOf(secrets.env), secrets.gitAccessToken ?? '']);
      if (attempt > 1) {
        log.write(`Trying again (attempt ${attempt})`);
      }

      live = await runtimeExecutor.run(job, secrets, {
        signal: watcher.signal,
        onLog: (line, level) => log.write(line, level),
        onStage: (next) => {
          if (next === stage) {
            return;
          }
          stage = next;
          void stateService.markStage(job.deploymentId, next).catch(() => undefined);
        }
      });

      if (watcher.signal.aborted || await stateService.isCancellationRequested(job.deploymentId)) {
        throw watcher.signal.reason ?? new DeploymentCancelled('cancelled');
      }

      const isPublic = isPublicWebServiceTarget({ kind: job.serviceKind, exposure: job.serviceExposure });
      const hosts = isPublic ? routeHostsFor(job) : [];
      const address = hosts[0] ? buildLocalAppUrl(hosts[0]) : null;

      // The address leads to the new version before it is called the current one, so "running"
      // always means that it can be opened.
      if (isPublic) {
        await ingressManager.syncRoutes({ projectId: job.projectId, containerId: live.containerId, port: live.internalPort });
        switched = true;
      }
      await stateService.markRunning({
        deploymentId: job.deploymentId,
        projectId: job.projectId,
        projectSlug: job.projectSlug,
        containerId: live.containerId,
        imageTag: live.imageTag,
        internalPort: live.internalPort,
        runtimeUrl: address,
        routeHosts: hosts
      });
      activated = true;

      // From here on the new version is the live one. Problems are repaired by reconciliation.
      try {
        await ingressManager.syncRoutes();
        await runtimeExecutor.retirePrevious(job);
      } catch (error) {
        logger.error('the previous version could not be replaced completely; reconciliation will retry', {
          deploymentId: job.deploymentId,
          message: getErrorMessage(error)
        });
        log.write('The new version is running, but switching over needs another moment.', 'warn');
      }

      log.write(address ? `Ready at ${address}` : 'Ready');
      await log.flush();
      emit(job, 'deployment.running', { containerId: live.containerId });
      logger.info('deployment finished', { deploymentId: job.deploymentId, containerId: live.containerId, attempt });

      await dependencies.afterActivation?.(job).catch((error: unknown) => {
        logger.warn('cleanup after a deployment failed', { deploymentId: job.deploymentId, message: getErrorMessage(error) });
      });
    } catch (error) {
      watcher.stop();
      await log.flush();

      if (switched && !activated) {
        // Back to the version that is still recorded as the current one.
        await ingressManager.syncRoutes().catch((routeError: unknown) => {
          logger.error('could not switch back to the current version; reconciliation will retry', { deploymentId: job.deploymentId, message: getErrorMessage(routeError) });
        });
      }
      if (live && !activated) {
        await runtimeExecutor.discard(job, live).catch((cleanupError: unknown) => {
          logger.error('could not remove an unused version', { deploymentId: job.deploymentId, message: getErrorMessage(cleanupError) });
        });
      }

      if (error instanceof DeploymentCancelled) {
        await finishCancelled(job);
        return;
      }

      const failure = classifyDeploymentFailure(error);
      const message = cleaner(failure.message);

      if (failure.retryable && attemptsLeft > 0) {
        log.write(`${message} Trying again shortly.`, 'warn');
        await log.flush();
        logger.warn('deployment attempt failed; retry scheduled', { deploymentId: job.deploymentId, code: failure.code, message, attempt });
        throw new Error(message);
      }

      await stateService.markFailed(job.deploymentId, message, failure.code);
      emit(job, 'deployment.failed', { code: failure.code, message });
      logger.error('deployment failed', { deploymentId: job.deploymentId, code: failure.code, message, attempt });
      throw new UnrecoverableError(message);
    } finally {
      watcher.stop();
    }
  };
}
