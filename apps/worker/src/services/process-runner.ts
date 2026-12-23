import { spawn } from 'node:child_process';

export interface ProcessRunOptions {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Receives every output line as soon as it is written. */
  onLine?: (line: string) => void;
}

export type ProcessRunner = (file: string, args: string[], options?: ProcessRunOptions) => Promise<void>;

export class ProcessFailedError extends Error {
  constructor(public readonly exitCode: number | null, public readonly lastLines: string[], command: string) {
    super(`${command} failed${exitCode === null ? '' : ` with exit code ${exitCode}`}${lastLines.length > 0 ? `: ${lastLines.slice(-40).join('\n')}` : ''}`);
    this.name = 'ProcessFailedError';
  }
}

const LINES_KEPT_FOR_ERRORS = 300;
const KILL_GRACE_MS = 5_000;

/** Runs a program without a shell and streams its output, so its size is unlimited. */
export const runProcess: ProcessRunner = (file, args, options = {}) =>
  new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();

    const child = spawn(file, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const lastLines: string[] = [];
    let killTimer: NodeJS.Timeout | undefined;

    const abort = () => {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    };
    options.signal?.addEventListener('abort', abort, { once: true });

    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      const emit = (line: string) => {
        if (line.trim().length === 0) {
          return;
        }
        lastLines.push(line);
        if (lastLines.length > LINES_KEPT_FOR_ERRORS) {
          lastLines.shift();
        }
        options.onLine?.(line);
      };
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        // Progress bars rewrite one line with carriage returns.
        const parts = (rest + chunk).split(/\r?\n|\r/);
        rest = parts.pop() ?? '';
        parts.forEach(emit);
      });
      stream.on('end', () => emit(rest));
    }

    const finish = () => {
      clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', abort);
    };
    child.on('error', (error) => {
      finish();
      reject(error);
    });
    child.on('close', (code) => {
      finish();
      if (options.signal?.aborted) {
        reject(options.signal.reason);
      } else if (code === 0) {
        resolve();
      } else {
        reject(new ProcessFailedError(code, lastLines, file));
      }
    });
  });
