import { createWorkerLifecycle } from './bootstrap.js';
import { env } from './config/env.js';
import { composeWorker } from './composition.js';
import { logger } from './logger/logger.js';
import { BackgroundScheduler } from './services/background-scheduler.js';
import { createDeploymentWorker } from './workers/deployment.worker.factory.js';

const { closeQueue, stateService, reconcile, watchProxy, processDeployment, internalApi } = composeWorker();
const stopWatchingProxy = watchProxy();

const deploymentWorker = createDeploymentWorker({
  processor: processDeployment,
  concurrency: env.DEPLOYMENT_CONCURRENCY
});

const lifecycle = createWorkerLifecycle({
  logger,
  scheduler: new BackgroundScheduler(stateService, logger, reconcile),
  reconcile,
  closeWorker: async () => {
    stopWatchingProxy();
    internalApi.closeAllConnections();
    await new Promise((resolve) => internalApi.close(resolve));
    await deploymentWorker.close();
    await closeQueue();
  }
});

internalApi.listen(env.INTERNAL_API_PORT, env.INTERNAL_API_HOST, () => {
  logger.info('internal API ready', { port: env.INTERNAL_API_PORT });
});

deploymentWorker.on('ready', () => {
  lifecycle.handleReady();
});

deploymentWorker.on('completed', (job) => {
  lifecycle.handleCompleted(job);
});

deploymentWorker.on('failed', (job, error) => {
  lifecycle.handleFailed(job, error);
});

const stopSignals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
for (const signal of stopSignals) {
  process.on(signal, () => {
    void lifecycle.shutdown(signal);
  });
}
