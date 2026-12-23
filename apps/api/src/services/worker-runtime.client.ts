import type { BackupTaskInput, BackupTaskState, RuntimeOverview, StorageUsage } from '@vcloudrunner/shared-types';
import { deriveInternalToken, sealJson } from '@vcloudrunner/shared-types/sealed';

import { env } from '../config/env.js';
import { RuntimeActionRejectedError, RuntimeUnavailableError } from '../server/domain-errors.js';

const DEFAULT_TIMEOUT_MS = 15_000;
/** Starting waits for the application to answer, and stopping for it to finish its work. */
const ACTION_TIMEOUT_MS = 180_000;
/** Docker measures every volume, which takes a while when there are many files. */
const STORAGE_TIMEOUT_MS = 55_000;

export interface RuntimeLogLine {
  timestamp: string;
  message: string;
}

export interface WorkerRuntime {
  getOverview(): Promise<RuntimeOverview>;
  start(deploymentId: string): Promise<void>;
  stop(deploymentId: string): Promise<void>;
  restart(deploymentId: string): Promise<void>;
  readLogs(deploymentId: string, options: { tail: number; since?: number }): Promise<RuntimeLogLine[]>;
  syncRoutes(): Promise<void>;
  readGitHead(input: { repositoryUrl: string; branch: string; accessToken?: string }): Promise<string | null>;
  startBackupTask(input: BackupTaskInput): Promise<string>;
  getBackupTask(taskId: string): Promise<BackupTaskState>;
  getStorageUsage(): Promise<StorageUsage>;
  cleanUpStorage(): Promise<{ versions: number; networks: number; copies: number }>;
  removeLeftoverFiles(volumeName: string): Promise<void>;
  removeProject(projectId: string, options: { deleteData: boolean }): Promise<void>;
}

/** Talks to the worker, the only component that may control containers. */
export class WorkerRuntimeClient implements WorkerRuntime {
  constructor(
    private readonly baseUrl = env.WORKER_INTERNAL_URL,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  private async request<T>(method: string, path: string, timeoutMs = DEFAULT_TIMEOUT_MS, text?: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}${path}`, {
        method,
        headers: { 'x-internal-token': deriveInternalToken(env.ENCRYPTION_KEY, 'worker-internal-api') },
        ...(text === undefined ? {} : { body: text }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw new RuntimeUnavailableError();
    }

    const body = await response.json().catch(() => ({})) as T & { code?: string; message?: string };
    if (!response.ok) {
      throw new RuntimeActionRejectedError(
        body.code ?? 'RUNTIME_ERROR',
        body.message ?? 'The action could not be completed.',
        response.status === 404 || response.status === 409 ? response.status : 502
      );
    }

    return body;
  }

  getOverview() {
    return this.request<RuntimeOverview>('GET', '/runtime/overview');
  }

  async start(deploymentId: string) {
    await this.request('POST', `/runtime/deployments/${deploymentId}/start`, ACTION_TIMEOUT_MS);
  }

  async stop(deploymentId: string) {
    await this.request('POST', `/runtime/deployments/${deploymentId}/stop`, ACTION_TIMEOUT_MS);
  }

  async restart(deploymentId: string) {
    await this.request('POST', `/runtime/deployments/${deploymentId}/restart`, ACTION_TIMEOUT_MS);
  }

  async readLogs(deploymentId: string, options: { tail: number; since?: number }) {
    const query = new URLSearchParams({ tail: String(options.tail), ...(options.since ? { since: String(options.since) } : {}) });
    const { lines } = await this.request<{ lines: RuntimeLogLine[] }>('GET', `/runtime/deployments/${deploymentId}/logs?${query}`);
    return lines;
  }

  async readGitHead(input: { repositoryUrl: string; branch: string; accessToken?: string }) {
    const { commit } = await this.request<{ commit: string | null }>('POST', '/runtime/git-head', 40_000, sealJson(env.ENCRYPTION_KEY, input));
    return commit;
  }

  async startBackupTask(input: BackupTaskInput) {
    // Sealed, because it contains the settings of every project.
    const { taskId } = await this.request<{ taskId: string }>('POST', '/runtime/backup-tasks', DEFAULT_TIMEOUT_MS, sealJson(env.ENCRYPTION_KEY, input));
    return taskId;
  }

  getBackupTask(taskId: string) {
    return this.request<BackupTaskState>('GET', `/runtime/backup-tasks/${taskId}`);
  }

  getStorageUsage() {
    return this.request<StorageUsage>('GET', '/runtime/storage', STORAGE_TIMEOUT_MS);
  }

  cleanUpStorage() {
    return this.request<{ versions: number; networks: number; copies: number }>('POST', '/runtime/storage/cleanup', STORAGE_TIMEOUT_MS);
  }

  async removeLeftoverFiles(volumeName: string) {
    await this.request('DELETE', `/runtime/leftover-files/${volumeName}`);
  }

  async syncRoutes() {
    await this.request('POST', '/runtime/routes/sync');
  }

  async removeProject(projectId: string, options: { deleteData: boolean }) {
    await this.request('DELETE', `/runtime/projects/${projectId}?deleteData=${options.deleteData}`, ACTION_TIMEOUT_MS);
  }
}
