import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { normalizeProjectServices, volumeNameFor } from '@vcloudrunner/shared-types';
import { eq } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { backups, platformSettings } from '../../db/schema.js';
import { BackupRunningError, DomainError, ProjectDatabaseNotFoundError, ProjectNotFoundError, StoredDataError } from '../../server/domain-errors.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import type { BackupsService } from '../backups/backups.service.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import type { ProjectsService } from '../projects/projects.service.js';

const MAX_FILE_BYTES = 4 * 1024 ** 3;
const BACKUP_WAIT_MS = 60 * 60_000;
const LEGACY_DATABASE_HOST = 'postgres';
const ACCESS_KEY = 'database-access';
/** Long enough for an evening, and never open for months because somebody forgot it. */
const ACCESS_HOURS = 12;

/** What became of a file that a database is filled from. Only kept until the platform restarts. */
export interface FillState {
  step: 'backup' | 'filling' | 'done' | 'failed';
  message: string | null;
  finishedAt: string | null;
}

interface DataServiceDependencies {
  runtime: Pick<WorkerRuntime, 'readDatabase' | 'fillDatabase' | 'listFiles' | 'readFile' | 'writeFile'>;
  backups: Pick<BackupsService, 'create'>;
  databasesService: Pick<ProjectDatabasesService, 'listProjectDatabases'>;
  projectsService: Pick<ProjectsService, 'getProjectById'>;
  deploymentsService: Pick<DeploymentsService, 'controlServices' | 'listDeployments'>;
  logger: { warn(details: Record<string, unknown>, message: string): void };
  directory?: string;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** What applications store, for the person it belongs to: databases as files, and the files themselves. */
export class DataService {
  private readonly fills = new Map<string, FillState>();
  private readonly directory: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly db: DbClient, private readonly dependencies: DataServiceDependencies) {
    this.directory = dependencies.directory ?? env.SNAPSHOT_DIR;
    this.sleep = dependencies.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.now = dependencies.now ?? Date.now;
  }

  /** Files that were on their way when the platform stopped. */
  async removeLeftovers() {
    for (const name of await readdir(this.directory).catch(() => [] as string[])) {
      if (name.startsWith('upload-')) await rm(join(this.directory, name), { force: true });
    }
  }

  private async findDatabase(projectId: string, databaseId: string) {
    const database = (await this.dependencies.databasesService.listProjectDatabases(projectId)).find((item) => item.id === databaseId);
    if (!database) throw new ProjectDatabaseNotFoundError();
    if (database.status !== 'ready') throw new StoredDataError('The database is not ready yet.');
    return { ...database, server: database.connectionHost === LEGACY_DATABASE_HOST ? 'platform' as const : 'apps' as const };
  }

  /** Keeps a file until it can be used. The connection of the browser must not wait for a backup. */
  private async receive(content: Readable): Promise<{ path: string; sizeBytes: number }> {
    const path = join(this.directory, `upload-${randomUUID()}`);
    let bytes = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        done(bytes > MAX_FILE_BYTES ? new StoredDataError('This file is larger than 4 GB.') : null, chunk);
      }
    });
    await mkdir(this.directory, { recursive: true });
    try {
      await pipeline(content, limit, createWriteStream(path, { mode: 0o600 }));
      return { path, sizeBytes: (await stat(path)).size };
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
  }

  // ---- Databases ----

  async readDatabase(projectId: string, databaseId: string) {
    const [project, database] = [await this.dependencies.projectsService.getProjectById(projectId), await this.findDatabase(projectId, databaseId)];
    if (!project) throw new ProjectNotFoundError();
    return {
      fileName: `${project.slug}-${database.name}-${new Date(this.now()).toISOString().slice(0, 10)}.sql`,
      content: await this.dependencies.runtime.readDatabase({ databaseName: database.databaseName, server: database.server })
    };
  }

  readFill(databaseId: string): FillState | null {
    return this.fills.get(databaseId) ?? null;
  }

  /** Replaces the contents of a database. The upload is awaited, everything after it is not. */
  async fillDatabase(projectId: string, databaseId: string, content: Readable) {
    const database = await this.findDatabase(projectId, databaseId);
    if (['backup', 'filling'].includes(this.fills.get(databaseId)?.step ?? '')) throw new StoredDataError('This database is being filled already.');
    const file = await this.receive(content);
    if (file.sizeBytes === 0) {
      await rm(file.path, { force: true });
      throw new StoredDataError('This file is empty.');
    }

    this.report(databaseId, 'backup');
    void this.performFill(projectId, database, file.path)
      .finally(() => rm(file.path, { force: true }))
      .then(() => this.report(databaseId, 'done'), (error: unknown) => {
        this.dependencies.logger.warn({ error, databaseId }, 'a database could not be filled');
        this.report(databaseId, 'failed', error instanceof DomainError ? error.message : 'Something unexpected happened. Nothing was changed.');
      });
    return this.readFill(databaseId)!;
  }

  private report(databaseId: string, step: FillState['step'], message: string | null = null) {
    this.fills.set(databaseId, { step, message, finishedAt: step === 'done' || step === 'failed' ? new Date(this.now()).toISOString() : null });
  }

  private async performFill(projectId: string, database: Awaited<ReturnType<DataService['findDatabase']>>, path: string) {
    await this.backUp(projectId);
    this.report(database.id, 'filling');
    await this.dependencies.runtime.fillDatabase({ databaseName: database.databaseName, server: database.server, username: database.username }, createReadStream(path));
    // Connections from before know other tables than there are now.
    const running = (await this.dependencies.deploymentsService.listDeployments(projectId)).filter((version) => version.status === 'running').map((version) => version.serviceName);
    for (const serviceName of database.serviceNames.filter((name) => running.includes(name))) {
      await this.dependencies.deploymentsService.controlServices({ projectId, action: 'restart', serviceName }).catch((error: unknown) => {
        this.dependencies.logger.warn({ error, projectId, serviceName }, 'an application could not be restarted after its database was filled');
        throw new StoredDataError('The database was filled, but the application does not start with it. Its logs show the reason. The backup from before is under Backups.');
      });
    }
  }

  /** Waits for a backup that is running, makes one, and only returns when it can be relied on. */
  private async backUp(projectId: string) {
    const giveUpAt = this.now() + BACKUP_WAIT_MS;
    for (;;) {
      if (this.now() > giveUpAt) throw new StoredDataError('The backup before it took too long. Nothing was changed.');
      try {
        const { id } = await this.dependencies.backups.create({ trigger: 'manual', projectIds: [projectId] });
        for (;;) {
          const row = await this.db.query.backups.findFirst({ where: eq(backups.id, id) });
          if (row?.status === 'ready') return;
          if (!row || row.status === 'failed') throw new StoredDataError(`The backup before it failed, so nothing was changed. ${row?.errorMessage ?? ''}`.trim());
          if (this.now() > giveUpAt) throw new StoredDataError('The backup before it took too long. Nothing was changed.');
          await this.sleep(1_000);
        }
      } catch (error) {
        if (!(error instanceof BackupRunningError)) throw error;
        await this.sleep(2_000);
      }
    }
  }

  // ---- Files that are kept between updates ----

  private async findVolume(projectId: string, serviceName: string, volume: string) {
    const project = await this.dependencies.projectsService.getProjectById(projectId);
    const service = project ? normalizeProjectServices(project.services).find((item) => item.name === serviceName) : undefined;
    if (!service?.volumes?.some((item) => item.name === volume)) throw new StoredDataError('This folder does not exist.', 404);
    return volumeNameFor(projectId, serviceName, volume);
  }

  async listFiles(input: { projectId: string; serviceName: string; volume: string; path: string }) {
    const { entries, more } = await this.dependencies.runtime.listFiles(await this.findVolume(input.projectId, input.serviceName, input.volume), input.path);
    return { entries, more };
  }

  async readFile(input: { projectId: string; serviceName: string; volume: string; path: string }) {
    return this.dependencies.runtime.readFile(await this.findVolume(input.projectId, input.serviceName, input.volume), input.path);
  }

  async writeFile(input: { projectId: string; serviceName: string; volume: string; path: string; name: string; content: Readable }) {
    const volumeName = await this.findVolume(input.projectId, input.serviceName, input.volume);
    // Docker has to know the size in advance.
    const file = await this.receive(input.content);
    try {
      await this.dependencies.runtime.writeFile(volumeName, { path: input.path, name: input.name, sizeBytes: file.sizeBytes, content: createReadStream(file.path) });
    } finally {
      await rm(file.path, { force: true });
    }
  }

  // ---- Database programs on this computer ----

  async readDatabaseAccess() {
    const row = await this.db.query.platformSettings.findFirst({ where: eq(platformSettings.key, ACCESS_KEY) });
    const until = (row?.value as { until?: string } | undefined)?.until ?? null;
    return { openUntil: until && Date.parse(until) > this.now() ? until : null, port: env.APPS_DATABASE_PORT };
  }

  async setDatabaseAccess(open: boolean) {
    const value = { until: open ? new Date(this.now() + ACCESS_HOURS * 60 * 60_000).toISOString() : null };
    await this.db.insert(platformSettings).values({ key: ACCESS_KEY, value }).onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: new Date(this.now()) } });
    return this.readDatabaseAccess();
  }
}
