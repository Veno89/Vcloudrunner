import { logger } from '../logger/logger.js';

type LogLevel = 'info' | 'warn' | 'error';

interface LogStore {
  appendLogs(deploymentId: string, lines: Array<{ level: string; message: string }>): Promise<void>;
}

const FLUSH_INTERVAL_MS = 500;
const MAX_LINES_PER_FLUSH = 500;

const SECRET_NAME = /(SECRET|TOKEN|PASS(WORD|WD)?|PWD|CREDENTIAL|PRIVATE|API_?KEY|ACCESS_?KEY|ENCRYPTION|SIGNING|_KEY$|DSN|AUTH)/i;
const PUBLIC_NAME = /^(NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_|VCLOUDRUNNER_)/;

/** Which settings must never show up in a log. Addresses, names and flags stay readable. */
export function secretValuesOf(settings: Record<string, string>): string[] {
  return Object.entries(settings).flatMap(([name, value]) => {
    if (PUBLIC_NAME.test(name)) {
      return [];
    }
    const password = /^[a-z][a-z0-9+.-]*:\/\/[^/?#\s]*:([^@/?#\s]+)@/i.exec(value)?.[1];
    if (password) {
      return [value, password];
    }
    return SECRET_NAME.test(name) || value.includes('PRIVATE KEY') ? [value, ...value.split('\n')] : [];
  });
}

/** Hides secret values, and control characters that would garble the log. */
export function createLineCleaner(secretValues: string[]) {
  const secrets = [...new Set(secretValues.map((value) => value.trim()))]
    // Short or common values such as "3000" or "true" would blank out ordinary text.
    .filter((value) => value.length >= 6 && !/^(true|false|production|development|localhost|\d+)$/i.test(value))
    .sort((left, right) => right.length - left.length);

  return (line: string) => {
    // eslint-disable-next-line no-control-regex
    let cleaned = line.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    for (const secret of secrets) {
      cleaned = cleaned.split(secret).join('••••••');
    }
    return cleaned;
  };
}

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
