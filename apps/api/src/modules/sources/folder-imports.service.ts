import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

import { analyzeProject, type ProjectAnalysis } from '@vcloudrunner/project-analyzer';
import { normalizeProjectServices } from '@vcloudrunner/shared-types';
import { openJson, sealJson } from '@vcloudrunner/shared-types/sealed';
import { and, eq, inArray, isNull, lt, ne } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { projects, sourceSnapshots } from '../../db/schema.js';
import {
  DomainError,
  FolderImportNotFoundError,
  HostAgentOfflineError,
  ProjectNotFoundError
} from '../../server/domain-errors.js';
import type { HostAgentService } from './host-agent.service.js';
import { writeSnapshot } from './snapshot-writer.js';

const ACTIVE_STATUSES = ['pending', 'choosing', 'fetching', 'receiving'] as const;
const UNUSED_IMPORT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type SnapshotRow = typeof sourceSnapshots.$inferSelect;

export interface FolderImportReport {
  ignoredFiles: number;
  withheldFiles: number;
  privateFiles: string[];
  unreadableFiles: number;
  /** Commits that the folder got from its online repository before it was copied. Null without one. */
  newCommits?: number | null;
  /** Files that these commits changed. */
  changedFiles?: number;
}

interface Logger {
  warn(details: Record<string, unknown>, message: string): void;
  error(details: Record<string, unknown>, message: string): void;
}

export interface FolderImportsDependencies {
  snapshotDirectory?: string;
  logger: Logger;
  /** Whether the running version was built from the same files with the same settings. */
  runsAlready(projectId: string, contentHash: string): Promise<boolean>;
  /** Called for imports that belong to a project, once their copy is complete. */
  deploySnapshot(input: { projectId: string; snapshotId: string; noCache: boolean }): Promise<void>;
}

/**
 * Docker leaves out what .dockerignore names, so folders in it need not be copied. This is only certain
 * when the project's own Dockerfile in the main folder builds everything. Otherwise Vcloudrunner writes
 * the Dockerfile, and then the rules of the project do not count.
 */
export function isBuiltByDockerfile(services: unknown): boolean {
  const built = normalizeProjectServices(services as Parameters<typeof normalizeProjectServices>[0]).filter((service) => !service.image);
  return built.length > 0 && built.every((service) => service.sourceRoot === '.' && service.build?.kind === 'dockerfile' && !/[\\/]/.test(service.build.dockerfilePath ?? 'Dockerfile'));
}

export class FolderImportsService {
  /** Imports that deploy by themselves when the copy is complete. */
  private readonly deployWhenReady = new Map<string, { projectId: string; noCache: boolean; evenIfUnchanged: boolean }>();
  private readonly directory: string;

  constructor(
    private readonly db: DbClient,
    private readonly agent: HostAgentService,
    private readonly dependencies: FolderImportsDependencies
  ) {
    this.directory = dependencies.snapshotDirectory ?? env.SNAPSHOT_DIR;
  }

  archivePath(snapshotId: string) {
    return join(this.directory, `${snapshotId}.tar.gz`);
  }

  /** After a restart nobody is waiting for these any more. */
  async recoverInterrupted() {
    await this.db.update(sourceSnapshots).set({
      status: 'failed',
      errorCode: 'INTERRUPTED',
      errorMessage: 'Vcloudrunner was restarted while the folder was being copied. Try again.',
      updatedAt: new Date()
    }).where(inArray(sourceSnapshots.status, [...ACTIVE_STATUSES]));
    await this.removeUnused();
  }

  /** Copies that were never turned into a project. */
  async removeUnused() {
    const removed = await this.db.delete(sourceSnapshots).where(and(
      isNull(sourceSnapshots.projectId),
      lt(sourceSnapshots.createdAt, new Date(Date.now() - UNUSED_IMPORT_MAX_AGE_MS))
    )).returning({ id: sourceSnapshots.id });

    for (const { id } of removed) {
      await rm(this.archivePath(id), { force: true });
    }
  }

  /** An update first gets new commits into the folder, if it belongs to a Git repository. */
  async start(input: { userId: string; projectId?: string; chooseFolder?: boolean; noCache?: boolean; folderAsItIs?: boolean; evenIfUnchanged?: boolean }) {
    if (!this.agent.isConnected()) {
      throw new HostAgentOfflineError();
    }

    const project = input.projectId
      ? await this.db.query.projects.findFirst({ where: eq(projects.id, input.projectId) })
      : null;
    if (input.projectId && !project) {
      throw new ProjectNotFoundError();
    }

    const folderId = input.chooseFolder ? null : project?.sourceFolderId ?? null;
    const [record] = await this.db.insert(sourceSnapshots).values({
      userId: input.userId,
      projectId: project?.id ?? null,
      folderId,
      status: folderId ? 'pending' : 'choosing'
    }).returning();

    if (project) {
      this.deployWhenReady.set(record!.id, { projectId: project.id, noCache: input.noCache === true, evenIfUnchanged: input.evenIfUnchanged === true || input.noCache === true });
    }
    this.agent.enqueue({
      id: record!.id, folderId,
      fields: {
        ...(project && isBuiltByDockerfile(project.services) ? { dockerIgnore: 'yes' } : {}),
        ...(project && !input.folderAsItIs ? { fetchChanges: 'yes' } : {})
      }
    });

    return this.view(record!);
  }

  async get(userId: string, id: string) {
    return this.view(await this.requireOwned(userId, id));
  }

  async cancel(userId: string, id: string) {
    const record = await this.requireOwned(userId, id);
    this.agent.remove(id);
    this.deployWhenReady.delete(id);
    if (ACTIVE_STATUSES.includes(record.status as typeof ACTIVE_STATUSES[number])) {
      await this.update(id, { status: 'cancelled' });
    }
  }

  async requireOwned(userId: string, id: string): Promise<SnapshotRow> {
    const record = await this.db.query.sourceSnapshots.findFirst({
      where: and(eq(sourceSnapshots.id, id), eq(sourceSnapshots.userId, userId))
    });
    if (!record) {
      throw new FolderImportNotFoundError();
    }
    return record;
  }

  /** Values from the project's own settings files. Only used on this server, never sent out. */
  readEnvironment(record: Pick<SnapshotRow, 'sealedEnv'>): Record<string, string> {
    return record.sealedEnv ? openJson<Record<string, string>>(env.ENCRYPTION_KEY, record.sealedEnv) : {};
  }

  // ---- Called by the folder helper ----

  async requireActive(id: string): Promise<SnapshotRow> {
    const record = await this.db.query.sourceSnapshots.findFirst({ where: eq(sourceSnapshots.id, id) });
    if (!record || !ACTIVE_STATUSES.includes(record.status as typeof ACTIVE_STATUSES[number])) {
      throw new FolderImportNotFoundError();
    }
    return record;
  }

  async fetching(id: string) {
    await this.requireActive(id);
    await this.update(id, { status: 'fetching' });
  }

  async folderChosen(id: string, folder: { folderId: string; name: string; path: string }) {
    await this.requireActive(id);
    await this.update(id, { status: 'receiving', folderId: folder.folderId, folderName: folder.name, folderPath: folder.path });
  }

  async receive(id: string, content: Readable) {
    const record = await this.requireActive(id);
    let lastUpdate = 0;

    try {
      const snapshot = await writeSnapshot(content, this.archivePath(id), (fileCount, sizeBytes) => {
        if (Date.now() - lastUpdate > 1_000) {
          lastUpdate = Date.now();
          void this.update(id, { fileCount, sizeBytes }).catch(() => undefined);
        }
      });
      const analysis = await analyzeProject(snapshot.files, { folderName: record.folderName ?? undefined });
      const environment = snapshot.filter.environmentValues();

      await this.update(id, {
        fileCount: snapshot.fileCount,
        sizeBytes: snapshot.sizeBytes,
        contentHash: snapshot.contentHash,
        analysis: analysis as unknown as Record<string, unknown>,
        report: {
          ignoredFiles: snapshot.filter.counts.ignored,
          withheldFiles: snapshot.filter.counts.private,
          privateFiles: snapshot.filter.privateFiles,
          unreadableFiles: 0
        } satisfies FolderImportReport,
        sealedEnv: Object.keys(environment).length > 0 ? sealJson(env.ENCRYPTION_KEY, environment) : null
      });
    } catch (error) {
      await this.fail(id, error instanceof DomainError ? error.code : 'COPY_FAILED', error instanceof DomainError ? error.message : 'The folder could not be copied. Try again.');
      if (!(error instanceof DomainError)) {
        this.dependencies.logger.error({ error, snapshotId: id }, 'folder copy failed');
      }
      throw error;
    }
  }

  async finish(id: string, result: { status: 'done' | 'cancelled' | 'failed'; code?: string; message?: string; unreadable?: number; newCommits?: number; changedFiles?: number }) {
    const record = await this.requireActive(id);

    if (result.status === 'cancelled') {
      this.deployWhenReady.delete(id);
      await this.update(id, { status: 'cancelled' });
      return;
    }
    if (result.status === 'failed' || !record.contentHash) {
      await this.fail(id, result.code ?? 'COPY_FAILED', result.message ?? 'The folder could not be copied. Try again.');
      return;
    }

    const deployment = this.deployWhenReady.get(id);
    this.deployWhenReady.delete(id);
    let status: 'ready' | 'unchanged' = 'ready';
    if (deployment) {
      const { projectId, noCache } = deployment;
      await this.db.update(projects).set({
        sourceFolderId: record.folderId,
        sourceFolderPath: record.folderPath,
        updatedAt: new Date()
      }).where(eq(projects.id, projectId));

      try {
        if (!deployment.evenIfUnchanged && await this.dependencies.runsAlready(projectId, record.contentHash)) {
          // The same copy is stored for the running version already.
          status = 'unchanged';
          await rm(this.archivePath(id), { force: true });
        } else {
          await this.dependencies.deploySnapshot({ projectId, noCache, snapshotId: id });
        }
      } catch (error) {
        this.dependencies.logger.warn({ error, projectId }, 'deployment after a folder copy could not start');
        await this.fail(id, 'DEPLOY_FAILED', error instanceof DomainError ? error.message : 'The deployment could not start. Try again.');
        return;
      }
    }

    // Last, because the dashboard stops asking then.
    await this.update(id, {
      status,
      report: { ...(record.report as object | null), unreadableFiles: result.unreadable ?? 0, newCommits: result.newCommits ?? null, changedFiles: result.changedFiles ?? 0 }
    });
  }

  async attachToProject(id: string, projectId: string) {
    // The settings are stored with the project now.
    await this.update(id, { projectId, sealedEnv: null });
  }

  private async fail(id: string, code: string, message: string) {
    this.deployWhenReady.delete(id);
    await this.update(id, { status: 'failed', errorCode: code.slice(0, 64), errorMessage: message.slice(0, 1_000), sealedEnv: null });
  }

  private async update(id: string, values: Partial<typeof sourceSnapshots.$inferInsert>) {
    await this.db.update(sourceSnapshots).set({ ...values, updatedAt: new Date() }).where(eq(sourceSnapshots.id, id));
  }

  private async view(record: SnapshotRow) {
    const sameFolder = record.status === 'ready' && record.folderId && !record.projectId
      ? await this.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(and(eq(projects.sourceFolderId, record.folderId), eq(projects.userId, record.userId), ne(projects.sourceType, 'git')))
      : [];
    const environment = this.readEnvironment(record);

    return {
      id: record.id,
      projectId: record.projectId,
      status: record.status,
      folderName: record.folderName,
      folderPath: record.folderPath,
      fileCount: record.fileCount,
      sizeBytes: record.sizeBytes,
      analysis: record.analysis as unknown as ProjectAnalysis | null,
      report: record.report as unknown as FolderImportReport | null,
      existingProjects: sameFolder,
      // Which settings the folder contains. Values that point to the developer's own computer
      // would not work inside a container, so they are marked.
      folderSettings: Object.entries(environment).filter(([, value]) => value !== '').map(([key, value]) => ({
        key,
        pointsToThisComputer: /\b(localhost|127\.0\.0\.1|host\.docker\.internal)\b/.test(value)
      })),
      error: record.errorCode ? { code: record.errorCode, message: record.errorMessage ?? '' } : null,
      createdAt: record.createdAt
    };
  }
}
