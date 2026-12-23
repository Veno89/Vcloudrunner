import type { HostMetrics } from '@vcloudrunner/shared-types';
import { tokensMatch } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';

const POLL_WAIT_MS = 25_000;
/** A helper that polls is silent for at most one waiting period. */
const CONNECTED_WITHIN_MS = POLL_WAIT_MS + 15_000;

export interface HostAgentTask {
  id: string;
  /** Set to copy a folder that was chosen before. Empty to let the person choose one. */
  folderId: string | null;
}

/**
 * Work for the folder helper on the computer itself. The helper asks for it with a waiting
 * request, so it never has to accept connections. Tasks live in memory: they only make sense
 * while somebody is waiting for the folder window.
 */
export class HostAgentService {
  private readonly tasks: HostAgentTask[] = [];
  private waiting: ((task: HostAgentTask | null) => void) | null = null;
  private lastSeenAt = 0;
  private metrics: HostMetrics | null = null;

  constructor(
    private readonly token = env.HOST_AGENT_TOKEN,
    private readonly now: () => number = Date.now,
    private readonly waitMs = POLL_WAIT_MS
  ) {}

  authenticate(authorization: string | undefined): boolean {
    const provided = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
    return this.token.length >= 32 && tokensMatch(this.token, provided);
  }

  isConnected(): boolean {
    return this.now() - this.lastSeenAt < CONNECTED_WITHIN_MS;
  }

  getHostMetrics(): HostMetrics | null {
    return this.isConnected() ? this.metrics : null;
  }

  touch() {
    this.lastSeenAt = this.now();
  }

  enqueue(task: HostAgentTask) {
    if (this.waiting) {
      this.waiting(task);
      return;
    }
    this.tasks.push(task);
  }

  remove(taskId: string) {
    const index = this.tasks.findIndex((task) => task.id === taskId);
    if (index >= 0) {
      this.tasks.splice(index, 1);
    }
  }

  poll(metrics: HostMetrics | null, signal?: AbortSignal): Promise<HostAgentTask | null> {
    this.touch();
    if (metrics) {
      this.metrics = metrics;
    }

    const next = this.tasks.shift();
    if (next) {
      return Promise.resolve(next);
    }

    // Only the newest request can still be answered, for example after the helper restarted.
    this.waiting?.(null);
    return new Promise((resolve) => {
      const finish = (task: HostAgentTask | null) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abandoned);
        if (this.waiting === finish) {
          this.waiting = null;
        }
        resolve(task);
      };
      const abandoned = () => finish(null);
      const timer = setTimeout(abandoned, this.waitMs);
      signal?.addEventListener('abort', abandoned, { once: true });
      this.waiting = finish;
    });
  }
}
