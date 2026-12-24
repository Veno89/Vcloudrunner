import { logger } from '../logger/logger.js';

type LogLevel = 'info' | 'warn' | 'error';

interface LogStore {
  appendLogs(deploymentId: string, lines: Array<{ level: string; message: string }>): Promise<void>;
}

const FLUSH_INTERVAL_MS = 500;
const MAX_LINES_PER_FLUSH = 500;

/** Collects output lines and writes them in batches instead of one query per line. */
export class DeploymentLogWriter {
  private pending: Array<{ level: LogLevel; message: string }> = [];
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: LogStore,
    private readonly deploymentId: string,
    private readonly clean: (line: string) => string
  ) {}

  write(message: string, level: LogLevel = 'info') {
    const cleaned = this.clean(message);
    if (cleaned.trim().length === 0) {
      return;
    }

    this.pending.push({ level, message: cleaned });
    this.timer ??= setTimeout(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    const lines = this.pending;
    this.pending = [];

    this.writing = this.writing.then(async () => {
      for (let index = 0; index < lines.length; index += MAX_LINES_PER_FLUSH) {
        await this.store.appendLogs(this.deploymentId, lines.slice(index, index + MAX_LINES_PER_FLUSH));
      }
    }).catch((error: unknown) => {
      // Losing log lines must not fail a deployment.
      logger.warn('could not store deployment log lines', {
        deploymentId: this.deploymentId,
        message: error instanceof Error ? error.message : String(error)
      });
    });

    await this.writing;
  }
}
