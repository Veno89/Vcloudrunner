interface WorkerLogger {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
  error(message: string, metadata?: Record<string, unknown>): void;
}

interface WorkerScheduler {
  start(): void;
  stop(): Promise<unknown>;
  publishHeartbeat(): Promise<unknown>;
}

interface WorkerJob {
  id?: string | number | null;
  data: {
    deploymentId: string;
    correlationId?: string | null;
  };
}

type ExitFn = (code: number) => void | never;

interface WorkerLifecycleDependencies {
  logger: WorkerLogger;
  scheduler: WorkerScheduler;
  reconcile: () => Promise<Record<string, number>>;
  closeWorker: () => Promise<unknown>;
  exit?: ExitFn;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function createWorkerLifecycle(dependencies: WorkerLifecycleDependencies) {
  const {
    logger,
    scheduler,
    reconcile,
    closeWorker
  } = dependencies;
  const exit = dependencies.exit ?? process.exit;

  let readyHandled = false;
  let shutdownPromise: Promise<void> | undefined;

  const handleReady = (): void => {
    if (readyHandled) {
      return;
    }

    readyHandled = true;
    logger.info('deployment worker ready');

    void scheduler.publishHeartbeat().catch((error) => {
      logger.warn('worker heartbeat publish failed', {
        message: errorMessage(error)
      });
    });

    void reconcile()
      .then((result) => {
        logger.info('applications checked after start', result);
      })
      .catch((error) => {
        // The scheduler repeats this, so a slow Docker start only delays it.
        logger.warn('applications could not be checked after start', {
          message: errorMessage(error)
        });
      });

    try {
      scheduler.start();
    } catch (error) {
      readyHandled = false;
      logger.error('worker scheduler start failed', {
        message: errorMessage(error)
      });
    }
  };

  const handleCompleted = (job: WorkerJob): void => {
    logger.info('job completed', {
      jobId: job.id,
      deploymentId: job.data.deploymentId,
      correlationId: job.data.correlationId ?? `queue-job:${job.id ?? 'unknown'}`
    });
  };

  const handleFailed = (job: WorkerJob | undefined, error: Error): void => {
    logger.error('job failed', {
      jobId: job?.id,
      deploymentId: job?.data.deploymentId,
      correlationId: job?.data.correlationId ?? `queue-job:${job?.id ?? 'unknown'}`,
      message: error.message
    });
  };

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      logger.info(`received ${signal}, shutting down worker`);

      let succeeded = true;

      try {
        await scheduler.stop();
      } catch (error) {
        succeeded = false;
        logger.error('worker scheduler stop failed', {
          signal,
          message: errorMessage(error)
        });
      }

      try {
        await closeWorker();
      } catch (error) {
        succeeded = false;
        logger.error('worker close failed', {
          signal,
          message: errorMessage(error)
        });
      }

      if (succeeded) {
        logger.info('worker shut down cleanly');
        exit(0);
        return;
      }

      exit(1);
    })();

    return shutdownPromise;
  };

  return {
    handleReady,
    handleCompleted,
    handleFailed,
    shutdown
  };
}
