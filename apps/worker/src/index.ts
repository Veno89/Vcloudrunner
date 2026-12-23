import { env } from './config/env.js';
import { composeWorker } from './composition.js';
import { createConfiguredWorkerLifecycle } from './configured-worker-lifecycle.factory.js';
import { logger } from './logger/logger.js';
import { createDeploymentWorker } from './workers/deployment.worker.factory.js';

const { stateService, reconcile, watchProxy, processDeployment, internalApi } = composeWorker();
const stopWatchingProxy = watchProxy();

const deploymentWorker = createDeploymentWorker({
  processor: processDeployment,
  concurrency: env.DEPLOYMENT_CONCURRENCY
});

const lifecycle = createConfiguredWorkerLifecycle({
  logger,
  createStateService: () => stateService,
  reconcile,
  closeWorker: async () => {
    stopWatchingProxy();
    internalApi.closeAllConnections();
    await new Promise((resolve) => internalApi.close(resolve));
    await deploymentWorker.close();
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
