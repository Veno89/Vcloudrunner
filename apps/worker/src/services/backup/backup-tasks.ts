import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

import {
  BACKUP_FILE_EXTENSION,
  type BackupAbout,
  type BackupCheck,
  type BackupItem,
  type BackupProject,
  type BackupTaskInput,
  type BackupTaskResult,
  type BackupTaskState
} from '@vcloudrunner/shared-types';
import { sealJson, sealText } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';
import { logger } from '../../logger/logger.js';
import { BackupFileError, createHeader, readBackup, readHeader, unlockHeader, writeBackup } from './archive.js';
import type { DatabaseCopies } from './database-copies.js';
import { countFiles, type FileCopies } from './file-copies.js';

const KEEP_FINISHED_MS = 60 * 60_000;

/** What an item of a stored backup is, worked out from its description. */
function describeItems(about: BackupAbout): Map<number, { type: BackupItem['type']; databaseName?: string }> {
  const items = new Map<number, { type: BackupItem['type']; databaseName?: string }>();
  for (const project of about.projects) {
    for (const database of project.databases) items.set(database.item, { type: 'database', databaseName: database.databaseName });
    for (const files of project.files) items.set(files.item, { type: 'files' });
    if (project.sourceItem !== null) items.set(project.sourceItem, { type: 'source' });
  }
  return items;
}

/**
 * Runs backup work one task at a time. The API starts a task and asks for its state, so long work
 * never depends on one open connection. After a restart of the worker a task is unknown, which
 * the API reports as interrupted.
 */
export class BackupTasks {
  private readonly tasks = new Map<string, BackupTaskState>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly databases: Pick<DatabaseCopies, 'readRoles' | 'dump' | 'restore' | 'tryRestore'>,
    private readonly files: Pick<FileCopies, 'read' | 'restore'>,
    private readonly directories = { backups: env.BACKUP_DIR, snapshots: env.SNAPSHOT_DIR }
  ) {}

  start(input: BackupTaskInput): string {
    const id = randomUUID();
    const task: BackupTaskState = { state: 'running', step: 'Waiting' };
    this.tasks.set(id, task);
    this.queue = this.queue.then(async () => {
      try {
        task.result = await this.run(input, (step) => { task.step = step; });
        task.state = 'done';
      } catch (error) {
        task.state = 'failed';
        task.error = {
          code: error instanceof BackupFileError ? error.code : 'BACKUP_FAILED',
          message: error instanceof Error ? error.message : String(error)
        };
        logger.error('backup work failed', { kind: input.kind, backupId: input.backupId, message: task.error.message });
      }
      setTimeout(() => this.tasks.delete(id), KEEP_FINISHED_MS).unref();
    });
    return id;
  }

  get(id: string): BackupTaskState | null {
    return this.tasks.get(id) ?? null;
  }

  path(backupId: string) {
    return join(this.directories.backups, `${backupId}${BACKUP_FILE_EXTENSION}`);
  }

  private run(input: BackupTaskInput, onStep: (step: string) => void): Promise<BackupTaskResult[BackupTaskInput['kind']]> {
    switch (input.kind) {
      case 'create': return this.create(input, onStep);
      case 'check': return this.check(input.backupId, input.dataKey, onStep).then((check) => ({ check }));
      case 'open': return this.open(input);
      case 'restore': return this.restore(input, onStep);
    }
  }

  private async create(input: Extract<BackupTaskInput, { kind: 'create' }>, onStep: (step: string) => void) {
    const projects: BackupProject[] = [];
    for (const project of input.about.projects) {
      onStep(`Reading ${project.name}`);
      projects.push({
        ...project,
        databases: await Promise.all(project.databases.map(async (database) => ({ ...database, roles: await this.databases.readRoles(database) })))
      });
    }
    const about: BackupAbout = { ...input.about, projects };

    const { sizeBytes } = await writeBackup({
      path: this.path(input.backupId),
      header: createHeader({ createdAt: about.createdAt, dataKey: input.dataKey, platformKey: env.ENCRYPTION_KEY, recovery: input.recovery }),
      dataKey: input.dataKey,
      about,
      items: input.items.map((item) => async (consume) => {
        if (item.type === 'database') {
          onStep('Copying databases');
          await this.databases.dump(item, consume);
        } else if (item.type === 'files') {
          onStep('Copying files');
          await this.files.read(item, consume);
        } else {
          onStep('Copying project folders');
          const path = join(this.directories.snapshots, `${item.snapshotId}.tar.gz`);
          if (await access(path).then(() => true, () => false)) await consume(createReadStream(path));
        }
      })
    });

    try {
      return { sizeBytes, sealedAbout: sealJson(env.ENCRYPTION_KEY, about), check: await this.check(input.backupId, input.dataKey, onStep) };
    } catch (error) {
      // A backup that cannot be restored would only give a false feeling of safety.
      await rm(this.path(input.backupId), { force: true });
      throw error;
    }
  }

  /** Reads everything back and restores every database into a temporary one. */
  private async check(backupId: string, dataKey: string, onStep: (step: string) => void): Promise<BackupCheck> {
    onStep('Checking that everything can be restored');
    const path = this.path(backupId);
    let items = new Map<number, { type: BackupItem['type']; databaseName?: string }>();
    const result: BackupCheck = { databases: [], files: 0 };
    // The description is part of the archive, so it is read first and used in the second pass.
    items = describeItems((await readBackup<BackupAbout>({ path, dataKey })).about);
    await readBackup({
      path,
      dataKey,
      onItem: async (index, content) => {
        const item = items.get(index);
        if (item?.type === 'database') {
          result.databases.push({ databaseName: item.databaseName!, tables: await this.databases.tryRestore(content) });
        } else if (item?.type === 'files') {
          result.files += await countFiles(content);
        } else {
          for await (const chunk of content) void chunk;
        }
      }
    });
    return result;
  }

  private async open(input: Extract<BackupTaskInput, { kind: 'open' }>): Promise<BackupTaskResult['open']> {
    const path = this.path(input.backupId);
    const unlocked = await unlockHeader((await readHeader(path)).header, env.ENCRYPTION_KEY, input.password);
    if (typeof unlocked === 'string') {
      return { state: unlocked };
    }
    const { about } = await readBackup<BackupAbout>({ path, dataKey: unlocked.dataKey });
    return {
      state: 'open',
      sealedDataKey: sealText(env.ENCRYPTION_KEY, unlocked.dataKey),
      sealedAbout: sealJson(env.ENCRYPTION_KEY, about),
      sizeBytes: (await stat(path)).size
    };
  }

  private async restore(input: Extract<BackupTaskInput, { kind: 'restore' }>, onStep: (step: string) => void) {
    const targets = new Map(input.targets.map((target) => [target.item, target]));
    await readBackup({
      path: this.path(input.backupId),
      dataKey: input.dataKey,
      onItem: async (index, content) => {
        const target = targets.get(index);
        if (target?.type === 'database') {
          onStep('Restoring the database');
          await this.databases.restore(content, target);
        } else if (target?.type === 'files') {
          onStep('Restoring files');
          await this.files.restore(content, target);
        } else if (target?.type === 'source') {
          onStep('Restoring the project folder');
          const path = join(this.directories.snapshots, `${target.snapshotId}.tar.gz`);
          await pipeline(content, createWriteStream(`${path}.part`));
          await rename(`${path}.part`, path);
        } else {
          for await (const chunk of content) void chunk;
        }
      }
    });
    return {};
  }
}
