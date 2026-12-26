import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { BackupTaskInput } from '@vcloudrunner/shared-types';
import { deriveInternalToken, openJson, tokensMatch } from '@vcloudrunner/shared-types/sealed';

import { env } from '../config/env.js';
import { BackupFileError } from './backup/archive.js';
import type { BackupTasks } from './backup/backup-tasks.js';
import type { DatabaseCopies } from './backup/database-copies.js';
import type { FileCopies } from './backup/file-copies.js';
import { RuntimeControlError, type RuntimeControl } from './runtime-control.js';
import { DeploymentFailure } from '../workers/deployment-errors.js';
import type { StorageMaintenance } from './storage-maintenance.js';

const DEPLOYMENT_PATH = /^\/runtime\/deployments\/([0-9a-f-]{36})\/(start|stop|restart|logs)$/;
const VOLUME_PATH = /^\/runtime\/leftover-files\/(vcloudrunner-data-[a-z0-9-]{1,120})$/;
const FILES_PATH = /^\/runtime\/files\/(vcloudrunner-data-[a-z0-9-]{1,120})(\/content)?$/;
const BACKUP_TASK_PATH = /^\/runtime\/backup-tasks\/([0-9a-f-]{36})$/;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const PROJECT_PATH = /^\/runtime\/projects\/([0-9a-f-]{36})$/;

export interface InternalApiDependencies {
  control: Pick<RuntimeControl, 'start' | 'stop' | 'restart' | 'logs' | 'getOverview'>;
  readGitHead(input: { repositoryUrl: string; branch: string; accessToken?: string }): Promise<string | null>;
  analyzeRepository(input: { repositoryUrl: string; branch: string; accessToken?: string }): Promise<unknown>;
  backups: Pick<BackupTasks, 'start' | 'get'>;
  databases: Pick<DatabaseCopies, 'dump' | 'fill'>;
  files: Pick<FileCopies, 'list' | 'readFile' | 'writeFile'>;
  storage: Pick<StorageMaintenance, 'usage' | 'cleanUp' | 'removeLeftoverFiles'>;
  syncRoutes(): Promise<void>;
  /** Removes everything a deleted project left behind in Docker. */
  removeProject(projectId: string, options: { deleteData: boolean }): Promise<void>;
  logger: { error(message: string, metadata?: Record<string, unknown>): void };
}

function send(response: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  response.end(text);
}

async function sendContent(response: ServerResponse, content: Readable, sizeBytes?: number) {
  response.writeHead(200, { 'Content-Type': 'application/octet-stream', ...(sizeBytes === undefined ? {} : { 'Content-Length': sizeBytes }) });
  await pipeline(content, response);
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      throw new RuntimeControlError('TOO_LARGE', 'The request is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * The only way for the API to reach Docker: a handful of actions on known deployments. It listens
 * on the platform network only and requires a token derived from the platform key.
 */
export function createInternalApi(dependencies: InternalApiDependencies): Server {
  const token = deriveInternalToken(env.ENCRYPTION_KEY, 'worker-internal-api');
  const { control } = dependencies;

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://worker');
    const route = `${request.method} ${url.pathname}`;

    if (!tokensMatch(token, request.headers['x-internal-token']?.toString())) {
      send(response, 401, { code: 'UNAUTHORIZED', message: 'Unauthorized' });
      return;
    }

    if (route === 'GET /runtime/overview') {
      send(response, 200, await control.getOverview());
      return;
    }
    if (route === 'POST /runtime/routes/sync') {
      await dependencies.syncRoutes();
      send(response, 200, { ok: true });
      return;
    }

    if (route === 'POST /runtime/git-head') {
      const input = openJson<{ repositoryUrl: string; branch: string; accessToken?: string }>(env.ENCRYPTION_KEY, await readBody(request));
      const commit = await dependencies.readGitHead(input).catch(() => {
        // Git may repeat the address in its message, so only the fact is passed on.
        throw new RuntimeControlError('REPOSITORY_UNAVAILABLE', 'The repository could not be reached. Check the internet connection and the access to it.');
      });
      send(response, 200, { commit });
      return;
    }
    if (route === 'POST /runtime/analysis') {
      const input = openJson<{ repositoryUrl: string; branch: string; accessToken?: string }>(env.ENCRYPTION_KEY, await readBody(request));
      send(response, 200, await dependencies.analyzeRepository(input).catch((error: unknown) => {
        throw error instanceof DeploymentFailure ? new RuntimeControlError('REPOSITORY_UNAVAILABLE', error.message) : new RuntimeControlError('REPOSITORY_UNAVAILABLE', 'The repository could not be downloaded. Check the internet connection and the address.');
      }));
      return;
    }
    if (route === 'POST /runtime/backup-tasks') {
      // Sealed, because it contains the settings of every project.
      const input = openJson<BackupTaskInput>(env.ENCRYPTION_KEY, await readBody(request));
      send(response, 202, { taskId: dependencies.backups.start(input) });
      return;
    }
    const backupTask = BACKUP_TASK_PATH.exec(url.pathname);
    if (backupTask && request.method === 'GET') {
      const task = dependencies.backups.get(backupTask[1]!);
      send(response, task ? 200 : 404, task ?? { code: 'NOT_FOUND', message: 'This work was interrupted.' });
      return;
    }
    if (url.pathname === '/runtime/database' && (request.method === 'GET' || request.method === 'PUT')) {
      const target = { databaseName: url.searchParams.get('name') ?? '', server: url.searchParams.get('server') === 'platform' ? 'platform' as const : 'apps' as const };
      if (request.method === 'GET') {
        await dependencies.databases.dump(target, (content) => sendContent(response, content), 'sql');
      } else {
        await dependencies.databases.fill(request, { ...target, username: url.searchParams.get('user') ?? '' });
        send(response, 200, { ok: true });
      }
      return;
    }
    const files = FILES_PATH.exec(url.pathname);
    if (files) {
      const [, volumeName, content] = files;
      const path = url.searchParams.get('path') ?? '';
      if (!content && request.method === 'GET') {
        send(response, 200, await dependencies.files.list(volumeName!, path));
        return;
      }
      if (content && request.method === 'GET') {
        await dependencies.files.readFile(volumeName!, path, (file, sizeBytes) => sendContent(response, file, sizeBytes));
        return;
      }
      if (content && request.method === 'PUT') {
        await dependencies.files.writeFile(volumeName!, { folder: path, name: url.searchParams.get('name') ?? '', sizeBytes: Number(request.headers['content-length'] ?? 0), content: request });
        send(response, 200, { ok: true });
        return;
      }
    }
    if (route === 'GET /runtime/storage') {
      send(response, 200, await dependencies.storage.usage());
      return;
    }
    if (route === 'POST /runtime/storage/cleanup') {
      send(response, 200, await dependencies.storage.cleanUp());
      return;
    }
    const volume = VOLUME_PATH.exec(url.pathname);
    if (volume && request.method === 'DELETE') {
      await dependencies.storage.removeLeftoverFiles(volume[1]!);
      send(response, 200, { ok: true });
      return;
    }

    const project = PROJECT_PATH.exec(url.pathname);
    if (project && request.method === 'DELETE') {
      await dependencies.removeProject(project[1]!, { deleteData: url.searchParams.get('deleteData') === 'true' });
      send(response, 200, { ok: true });
      return;
    }

    const match = DEPLOYMENT_PATH.exec(url.pathname);
    const action = match?.[2];
    if (match && action === 'logs' && request.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0);
      send(response, 200, {
        lines: await control.logs(match[1]!, {
          tail: Number(url.searchParams.get('tail') ?? 200) || 200,
          ...(Number.isFinite(since) && since > 0 ? { since } : {})
        })
      });
      return;
    }
    if (match && request.method === 'POST' && (action === 'start' || action === 'stop' || action === 'restart')) {
      await control[action](match[1]!);
      send(response, 200, { ok: true });
      return;
    }

    send(response, 404, { code: 'NOT_FOUND', message: 'Not found' });
  };

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        // Half of a file must not look like a whole one.
        response.destroy();
        return;
      }
      if (error instanceof BackupFileError) {
        send(response, /NOT_FOUND$/.test(error.code) ? 404 : 409, { code: error.code, message: error.message });
        return;
      }
      if (error instanceof RuntimeControlError) {
        send(response, error.status, { code: error.code, message: error.message });
        return;
      }
      dependencies.logger.error('internal request failed', {
        path: request.url,
        message: error instanceof Error ? error.message : String(error)
      });
      send(response, 500, { code: 'RUNTIME_ERROR', message: error instanceof Error ? error.message : String(error) });
    });
  });
}
