import type { HostMetrics } from '@vcloudrunner/shared-types';
import { tokensMatch } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';

const POLL_WAIT_MS = 25_000;
/** A helper that polls is silent for at most one waiting period. */
const CONNECTED_WITHIN_MS = POLL_WAIT_MS + 15_000;

export interface HostAgentTask {
  id: string;
  /** Set to copy or read a folder that was chosen before. Empty to let the person choose one. */
  folderId: string | null;
  /** Empty for copying a project folder. */
  kind?: 'choose-backup-folder' | 'save-backup' | 'open-backup' | 'notify' | 'ask-assistant' | 'apply-changes' | 'undo-changes';
  /** Further details for the helper, one line each. */
  fields?: Record<string, string>;
}

/** Lines instead of JSON: Windows PowerShell 5.1 comes without a small JSON reader. */
export function describeTask(task: HostAgentTask): string {
  return Object.entries({ id: task.id, folderId: task.folderId ?? '', ...(task.kind ? { kind: task.kind } : {}), ...task.fields })
    .map(([key, value]) => `${key}=${value.replace(/[\r\n]/g, ' ')}\n`)
    .join('');
}

/**
 * Work for the folder helper on the computer itself. The helper asks for it with a waiting
 * request, so it never has to accept connections. Tasks live in memory: they only make sense
 * while somebody is waiting for the folder window.
 */
export class HostAgentService {
  private readonly tasks: HostAgentTask[] = [];
  private waiting: ((task: HostAgentTask | null) => void) | null = null;
  private stopping = false;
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

  update(metrics: HostMetrics | null) {
    this.touch();
    if (metrics) {
      this.metrics = metrics;
    }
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

  /** Answers the waiting request, so that it does not hold up the end of the server. */
  stop() {
    this.stopping = true;
    this.waiting?.(null);
  }

  poll(metrics: HostMetrics | null, signal?: AbortSignal): Promise<HostAgentTask | null> {
    this.update(metrics);

    const next = this.tasks.shift();
    if (next || this.stopping) {
      return Promise.resolve(next ?? null);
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
