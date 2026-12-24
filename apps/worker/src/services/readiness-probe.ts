import type { AppNetworks } from './app-networks.js';
import type { ContainerDetails, ContainerRuntimeManager } from './runtime/container-runtime-manager.js';

const POLL_INTERVAL_MS = 1_000;
const PROBE_TIMEOUT_SECONDS = 4;
/** A process without a port counts as started once it has stayed up this long. */
const WORKER_SETTLE_MS = 6_000;

export type ReadinessFailureReason = 'exited' | 'out-of-memory' | 'no-answer' | 'server-error' | 'unhealthy';

export class ReadinessError extends Error {
  constructor(public readonly reason: ReadinessFailureReason, message: string) {
    super(message);
    this.name = 'ReadinessError';
  }
}

export interface ReadinessInput {
  containerId: string;
  containerName: string;
  /** Null for background workers, which do not listen. */
  port: number | null;
  path?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

function describeExit(details: Pick<ContainerDetails, 'exitCode' | 'outOfMemory'> | null) {
  if (details?.outOfMemory) {
    return new ReadinessError('out-of-memory', 'The application used more memory than its limit and was stopped.');
  }

  return new ReadinessError(
    'exited',
    details?.exitCode !== null && details?.exitCode !== undefined
      ? `The application stopped right after starting (exit code ${details.exitCode}).`
      : 'The application stopped right after starting.'
  );
}

/**
 * Waits until an application really answers. The probe runs inside the proxy container, so it
 * checks the same path that visitors will use.
 */
export class ReadinessProbe {
  constructor(
    private readonly runtime: ContainerRuntimeManager,
    private readonly networks: Pick<AppNetworks, 'findProxyContainer'>,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms)),
    private readonly now: () => number = Date.now
  ) {}

  async waitUntilReady(input: ReadinessInput): Promise<void> {
    const startedAt = this.now();
    let lastStatus: number | null = null;

    for (;;) {
      input.signal?.throwIfAborted();

      const details = await this.runtime.inspectContainer(input.containerId);
      if (!details || !details.running || details.restartCount > 0) {
        throw describeExit(await this.findCause(details, startedAt));
      }

      const elapsed = this.now() - startedAt;
      if (details.health === 'unhealthy') {
        throw new ReadinessError('unhealthy', 'The application\'s own health check reports a problem.');
      }

      if (details.health !== 'starting') {
        if (input.port === null) {
          if (elapsed >= WORKER_SETTLE_MS) {
            return;
          }
        } else {
          const status = await this.probe(input.containerName, input.port, input.path ?? '/');
          lastStatus = status ?? lastStatus;
          const accepted = input.path ? status !== null && status < 400 : status !== null && status < 500;
          if (accepted) {
            return;
          }
        }
      }

      if (elapsed >= input.timeoutMs) {
        const seconds = Math.round(input.timeoutMs / 1_000);
        if (lastStatus !== null) {
          throw new ReadinessError(
            'server-error',
            `The application started, but ${input.path ?? 'its start page'} still answers with error ${lastStatus} after ${seconds} seconds.`
          );
        }
        throw new ReadinessError(
          'no-answer',
          input.port === null
            ? `The application was not ready within ${seconds} seconds.`
            : `The application started, but nothing answers on port ${input.port} after ${seconds} seconds.`
        );
      }

      await this.sleep(POLL_INTERVAL_MS);
    }
  }

  /** Docker restarts a stopped application within moments and then forgets why it stopped. */
  private async findCause(details: ContainerDetails | null, startedAt: number) {
    if (!details || details.outOfMemory || details.restartCount === 0) {
      return details;
    }
    // The container was started shortly before this check.
    const stop = await this.runtime.readLastStop(details.id, startedAt - 30_000).catch(() => null);
    return stop ? { outOfMemory: stop.outOfMemory, exitCode: stop.exitCode ?? details.exitCode } : details;
  }

  /** Returns the HTTP status, or null when nothing speaks HTTP on the port yet. */
  private async probe(host: string, port: number, path: string): Promise<number | null> {
    const proxy = await this.networks.findProxyContainer();
    if (!proxy) {
      throw new Error('The platform proxy (Caddy) is not running, so the application cannot be checked.');
    }

    // Values are arguments of a program, so nothing in them can be read as a command. The first
    // status counts: following a redirect may fail here although browsers manage it.
    const status = /HTTP\/\d(?:\.\d)? (\d{3})/;
    const result = await this.runtime.exec(
      proxy,
      ['wget', '-S', '-O', '/dev/null', '-T', String(PROBE_TIMEOUT_SECONDS), '-U', 'vcloudrunner-readiness', '--header', 'Host: localhost', `http://${host}:${port}${path}`],
      (PROBE_TIMEOUT_SECONDS + 3) * 1_000,
      status
    ).catch(() => null);
    const match = status.exec(result?.output ?? '');

    return match ? Number(match[1]) : null;
  }
}
