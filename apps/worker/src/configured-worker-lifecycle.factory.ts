import { createWorkerLifecycle } from './bootstrap.js';
import { createDeploymentStateService } from './services/deployment-state.service.factory.js';
import { createBackgroundScheduler } from './services/background-scheduler.factory.js';

interface WorkerLogger {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;
}

type WorkerStateService = object;

interface WorkerScheduler {
  start(): void;
  stop(): Promise<unknown>;
  publishHeartbeat(): Promise<unknown>;
}

interface CreateSchedulerOptions {
  stateService: WorkerStateService;
  reconcile: () => Promise<unknown>;
  logger: WorkerLogger;
}

interface WorkerJob {
  id?: string | number | null;
  data: {
    deploymentId: string;
    correlationId?: string | null;
  };
}

export interface WorkerLifecycle {
  handleReady(): void;
  handleCompleted(job: WorkerJob): void;
  handleFailed(job: WorkerJob | undefined, error: Error): void;
  shutdown(signal: NodeJS.Signals): Promise<void>;
}

interface CreateConfiguredWorkerLifecycleOptions {
  logger: WorkerLogger;
  closeWorker: () => Promise<unknown>;
  createStateService?: () => WorkerStateService;
  reconcile: () => Promise<Record<string, number>>;
  createScheduler?: (options: CreateSchedulerOptions) => WorkerScheduler;
}

export function createConfiguredWorkerLifecycle(
  options: CreateConfiguredWorkerLifecycleOptions
): WorkerLifecycle {
  const createStateServiceFn =
    options.createStateService ?? (createDeploymentStateService as unknown as () => WorkerStateService);
  const createSchedulerFn =
    options.createScheduler ??
    (createBackgroundScheduler as unknown as (options: CreateSchedulerOptions) => WorkerScheduler);

  const stateService = createStateServiceFn();
  const scheduler = createSchedulerFn({
    stateService,
    reconcile: options.reconcile,
    logger: options.logger
  });

  return createWorkerLifecycle({
    logger: options.logger,
    scheduler,
    reconcile: options.reconcile,
    closeWorker: options.closeWorker
  });
}
