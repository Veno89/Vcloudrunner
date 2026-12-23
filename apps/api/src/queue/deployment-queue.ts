import { Queue } from 'bullmq';
import { QUEUE_NAMES, type DeploymentJobPayload } from '@vcloudrunner/shared-types';

import { redisConnection } from './redis.js';

type QueueLike = Pick<
  Queue<DeploymentJobPayload, unknown, 'deploy'>,
  'add' | 'getJobs' | 'getJob'
> & Partial<Pick<Queue<DeploymentJobPayload, unknown, 'deploy'>, 'close'>>;

export class DeploymentQueue {
  private queueInstance?: QueueLike;

  constructor(queue?: QueueLike) {
    this.queueInstance = queue;
  }

  // The default queue opens a Redis connection, so it is only created on first use.
  private get queue(): QueueLike {
    this.queueInstance ??= new Queue<DeploymentJobPayload, unknown, 'deploy'>(QUEUE_NAMES.deployment, {
      connection: redisConnection
    });
    return this.queueInstance;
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

  async close() {
    await this.queueInstance?.close?.();
  }
}
