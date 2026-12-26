import { Worker, type WorkerOptions } from 'bullmq';
import { QUEUE_NAMES, type DeploymentJobPayload } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { parseRedisConnectionOptions } from '../queue/redis.js';
import { createDeploymentJobProcessor } from './deployment-job-processor.js';

type DeploymentWorkerProcessor = ReturnType<typeof createDeploymentJobProcessor>;

interface DeploymentWorkerConstructor {
  new (
    name: string,
    processor: DeploymentWorkerProcessor,
    opts: WorkerOptions
  ): Worker<DeploymentJobPayload>;
}

export interface CreateDeploymentWorkerOptions {
  WorkerClass?: DeploymentWorkerConstructor;
  processor?: DeploymentWorkerProcessor;
  connection?: WorkerOptions['connection'];
  concurrency?: number;
}

export function createDeploymentWorker(options: CreateDeploymentWorkerOptions = {}) {
  const {
    WorkerClass = Worker as unknown as DeploymentWorkerConstructor,
    processor,
    connection,
    concurrency = 2
  } = options;

  if (!processor) {
    throw new Error('createDeploymentWorker requires an explicit processor');
  }

  return new WorkerClass(QUEUE_NAMES.deployment, processor, {
    connection: connection ?? parseRedisConnectionOptions(env.REDIS_URL),
    concurrency,
    // How soon a deployment continues after the computer or this process stopped in the middle.
    stalledInterval: 10_000,
    maxStalledCount: 3
  });
}
