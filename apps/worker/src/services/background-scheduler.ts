import type { DeploymentStateService } from './deployment-state.service.js';
import { env } from '../config/env.js';
import { logger as defaultLogger } from '../logger/logger.js';

type Logger = typeof defaultLogger;

interface ScheduledTask {
  name: string;
  intervalMs: number;
  handler: () => Promise<void>;
  timer?: ReturnType<typeof setInterval>;
  running?: boolean;
}

interface SchedulerClock {
  setInterval(handler: () => void, intervalMs: number): ReturnType<typeof setInterval>;
  clearInterval(timer: ReturnType<typeof setInterval>): void;
}

const defaultClock: SchedulerClock = {
  setInterval: (handler, intervalMs) => setInterval(handler, intervalMs),
  clearInterval: (timer) => clearInterval(timer)
};

export class BackgroundScheduler {
  private tasks: ScheduledTask[] = [];
  private started = false;

  constructor(
    private readonly stateService: DeploymentStateService,
    private readonly logger: Logger,
    private readonly reconcile: () => Promise<unknown> = async () => undefined,
    private readonly clock: SchedulerClock = defaultClock
  ) {
    this.registerTasks();
  }

  private registerTasks(): void {
    this.tasks = [
      {
        name: 'log-retention',
        intervalMs: env.DEPLOYMENT_LOG_PRUNE_INTERVAL_MS,
        handler: () => this.stateService.pruneLogsByRetentionWindow().then(() => undefined),
      },
      {
        name: 'stuck-recovery',
        intervalMs: env.DEPLOYMENT_STUCK_RECOVERY_INTERVAL_MS,
        handler: async () => {
          const count = await this.stateService.recoverStuckDeployments();
          if (count > 0) this.logger.warn('stuck deployment recovery sweep completed', { recoveredCount: count });
        },
      },
      {
        name: 'reconcile',
        intervalMs: env.RECONCILE_INTERVAL_MS,
        handler: () => this.reconcile().then(() => undefined),
      },
    ];
  }

  private runTask(task: ScheduledTask): void {
    if (task.running) {
      return;
    }

    task.running = true;

    void task.handler().catch((error) => {
      this.logger.warn(`${task.name} background task failed`, {
        message: error instanceof Error ? error.message : String(error),
      });
    }).finally(() => {
      task.running = false;
    });
  }

  start(): void {
    if (this.started) {
      return;
    }

    this.started = true;

    for (const task of this.tasks) {
      task.timer = this.clock.setInterval(() => {
        this.runTask(task);
      }, task.intervalMs);
    }
  }

  stop(): void {
    for (const task of this.tasks) {
      if (task.timer) {
        this.clock.clearInterval(task.timer);
        task.timer = undefined;
      }
    }

    this.started = false;
  }
}
