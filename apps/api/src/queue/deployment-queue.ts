import { Queue } from 'bullmq';
import { QUEUE_NAMES, type DeploymentJobPayload, type DeploymentStopJobPayload } from '@vcloudrunner/shared-types';

import { redisConnection } from './redis.js';

type QueueLike = Pick<
  Queue<DeploymentJobPayload, unknown, 'deploy'>,
  'add' | 'getJobs' | 'getJob'
> & Partial<Pick<Queue<DeploymentJobPayload, unknown, 'deploy'>, 'close'>>;

type StopQueueLike = Pick<Queue<DeploymentStopJobPayload, unknown, 'stop'>, 'add'>
  & Partial<Pick<Queue<DeploymentStopJobPayload, unknown, 'stop'>, 'close'>>;

export class DeploymentQueue {
  private queueInstance?: QueueLike;
  private stopQueueInstance?: StopQueueLike;

  constructor(queue?: QueueLike, stopQueue?: StopQueueLike) {
    this.queueInstance = queue;
    this.stopQueueInstance = stopQueue;
  }

  // Default queues open a Redis connection, so they are only created on first use.
  private get queue(): QueueLike {
    this.queueInstance ??= new Queue<DeploymentJobPayload, unknown, 'deploy'>(QUEUE_NAMES.deployment, {
      connection: redisConnection
    });
    return this.queueInstance;
  }

  private get stopQueue(): StopQueueLike {
    this.stopQueueInstance ??= new Queue<DeploymentStopJobPayload, unknown, 'stop'>(QUEUE_NAMES.deploymentStop, {
      connection: redisConnection
    });
    return this.stopQueueInstance;
  }

  enqueue(payload: DeploymentJobPayload) {
    return this.queue.add('deploy', payload, {
      jobId: payload.deploymentId,
      removeOnComplete: 100,
      removeOnFail: 1000,
      attempts: 4,
      backoff: {
        type: 'exponential',
        delay: 5000
      }
    });
  }

  async cancelQueuedDeployment(deploymentId: string) {
    let removed = false;

    let directMatch;
    try {
      directMatch = await this.queue.getJob(deploymentId);
    } catch {
      directMatch = undefined;
    }

    if (directMatch) {
      try {
        await directMatch.remove();
        removed = true;
      } catch {
        // Fall back to queue scan for compatibility with racey/legacy job states.
      }
    }

    let jobs;
    try {
      jobs = await this.queue.getJobs(['waiting', 'delayed', 'paused', 'prioritized']);
    } catch (error) {
      if (removed) {
        return true;
      }

      throw error;
    }

    for (const job of jobs) {
      if (job.data.deploymentId !== deploymentId) {
        continue;
      }

      try {
        await job.remove();
        removed = true;
      } catch {
        // Continue scanning: another matching queued entry may still be removable.
      }
    }

    return removed;
  }

  async enqueueStop(payload: DeploymentStopJobPayload) {
    await this.stopQueue.add('stop', payload, {
      jobId: `stop-${payload.deploymentId}`,
      removeOnComplete: 100,
      removeOnFail: 100,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 }
    });
  }

  async close() {
    await this.queueInstance?.close?.();
    await this.stopQueueInstance?.close?.();
  }
}
