import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  BACKUP_FILE_EXTENSION,
  normalizeProjectServices,
  volumeNameFor,
  type BackupAbout,
  type BackupCheck,
  type BackupItem,
  type BackupProject,
  type BackupRestoreTarget,
  type BackupTaskInput,
  type BackupTaskResult,
  type RecoveryKey
} from '@vcloudrunner/shared-types';
import { deriveRecoveryKey, openJson, openText, sealJson, sealText } from '@vcloudrunner/shared-types/sealed';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { backupRestores, backups, deployments, platformSettings, projectDatabases, projectDatabaseServiceLinks, projects, scheduledRequests, sourceSnapshots } from '../../db/schema.js';
import {
  BackupNotFoundError,
  BackupNotUsableError,
  BackupRunningError,
  DomainError,
  HostAgentOfflineError
} from '../../server/domain-errors.js';
import { LEGACY_DATABASE_HOST } from '../../services/managed-postgres-provisioner.service.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import type { EnvironmentService } from '../environment/environment.service.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import { createSlug, localAppUrl, type ProjectLaunchService } from '../sources/project-launch.service.js';
import { isBackupDue, nextRun, type BackupSchedule } from './backup-schedule.js';

const SETTINGS_KEY = 'backups';
const COPY_RETRY_MS = 15 * 60_000;
const TASK_POLL_MS = 1_000;

type BackupRow = typeof backups.$inferSelect;

export interface BackupContents {
  projectId: string;
  name: string;
  databases: number;
  files: number;
  source: boolean;
}

interface StoredSettings extends BackupSchedule {
  automatic: boolean;
  enabledAt: number;
  /** How many automatic backups stay on this computer. Older ones are deleted. */
  keep: number;
  /** Null means every project, including ones that are added later. */
  projectIds: string[] | null;
  folderId: string | null;
  folderPath: string | null;
  sealedRecovery: string | null;
}

export type BackupSettingsInput = Pick<StoredSettings, 'automatic' | 'frequency' | 'weekday' | 'time' | 'timeZone' | 'keep' | 'projectIds'>;

const DEFAULT_SETTINGS: StoredSettings = {
  automatic: false, enabledAt: 0, frequency: 'daily', weekday: 0, time: '03:00', timeZone: 'UTC', keep: 7,
  projectIds: null, folderId: null, folderPath: null, sealedRecovery: null
};

/** What the folder helper is asked to do. Each kind is started by a person or follows a backup. */
type HelperWork =
  | { kind: 'choose-backup-folder' }
  | { kind: 'save-backup'; backupId: string; remove: string[]; spare: string[] }
  | { kind: 'open-backup'; backupId: string };

interface BackupsServiceDependencies {
  runtime: Pick<WorkerRuntime, 'startBackupTask' | 'getBackupTask'>;
  agent: Pick<HostAgentService, 'enqueue' | 'isConnected' | 'remove'>;
  projectsService: Pick<ProjectsService, 'createProject' | 'removeProject'>;
  environmentService: Pick<EnvironmentService, 'list' | 'upsert'>;
  databasesService: Pick<ProjectDatabasesService, 'createProjectDatabase'>;
  deploymentsService: Pick<DeploymentsService, 'deployAllServices'>;
  launchService: Pick<ProjectLaunchService, 'findFreeSlug'>;
  logger: { warn(details: Record<string, unknown>, message: string): void; error(details: Record<string, unknown>, message: string): void };
  directory?: string;
  now?: () => number;
}

export function backupFileName(row: Pick<BackupRow, 'id' | 'madeAt'>) {
  const [day, time] = row.madeAt.toISOString().split('T') as [string, string];
  return `vcloudrunner-${day.replace(/-/g, '')}-${time.slice(0, 8).replace(/:/g, '')}-${row.id.slice(0, 8)}${BACKUP_FILE_EXTENSION}`;
}

/**
 * Copies that may be deleted when the drive is too full for a new one, oldest first: those of automatic
 * backups, and those whose backup is gone here. The newest copy always stays, so there is one until the
 * next is complete.
 */
export function findSpareCopies(copied: string[], known: Map<string, Pick<BackupRow, 'trigger'>>): string[] {
  return [...copied].sort().slice(0, -1).filter((name) => known.get(name)?.trigger !== 'manual');
}

/** Makes settings of a restored copy point to the copy instead of to the original. */
export function rewriteAddresses(value: string, from: { slug: string; address: string }, to: { slug: string; address: string }) {
  const host = (address: string) => address.replace(/^https?:\/\//, '');
  return value
    .replaceAll(from.address, to.address)
    .replaceAll(host(from.address), host(to.address))
    .replaceAll(`svc-${from.slug}-`, `svc-${to.slug}-`);
}

export class BackupsService {
  private readonly directory: string;
  private readonly now: () => number;
  private readonly helperWork = new Map<string, HelperWork>();
  private folderProblem: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly db: DbClient, private readonly dependencies: BackupsServiceDependencies) {
    this.directory = dependencies.directory ?? env.BACKUP_DIR;
    this.now = dependencies.now ?? Date.now;
  }

  // ---- Life cycle ----

  start() {
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => this.dependencies.logger.warn({ error }, 'backup schedule could not be checked'));
    }, 60_000);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Nothing continues over a restart of this process, so open work is closed with a reason. */
  async recoverInterrupted() {
    const message = 'Vcloudrunner or the computer was restarted in between. Try again.';
    await this.db.update(backups).set({ status: 'failed', errorMessage: message, step: null, finishedAt: new Date() }).where(inArray(backups.status, ['running', 'receiving']));
    await this.db.update(backups).set({ copyStatus: 'pending' }).where(eq(backups.copyStatus, 'copying'));
    await this.db.update(backupRestores).set({ status: 'failed', errorMessage: message, step: null, finishedAt: new Date() }).where(eq(backupRestores.status, 'running'));
  }

  async tick() {
    const settings = await this.readSettings();
    if (settings.automatic) {
      const attempts = await this.db.select({ createdAt: backups.createdAt, status: backups.status }).from(backups).where(eq(backups.trigger, 'scheduled')).orderBy(desc(backups.createdAt)).limit(5);
      if (isBackupDue({ schedule: settings, enabledAt: settings.enabledAt, now: this.now(), attempts: attempts.map((row) => ({ at: row.createdAt.getTime(), succeeded: row.status !== 'failed' })) }) && !await this.isBusy() && (await this.db.select({ id: projects.id }).from(projects).limit(1)).length > 0) {
        await this.create({ trigger: 'scheduled', projectIds: settings.projectIds });
      }
    }
    await this.copyPending(false);
  }

  // ---- Settings ----

  private async readSettings(): Promise<StoredSettings> {
    const row = await this.db.query.platformSettings.findFirst({ where: eq(platformSettings.key, SETTINGS_KEY) });
    return { ...DEFAULT_SETTINGS, ...(row?.value as Partial<StoredSettings> | undefined) };
  }

  private async writeSettings(values: Partial<StoredSettings>) {
    const value = { ...await this.readSettings(), ...values } as unknown as Record<string, unknown>;
    await this.db.insert(platformSettings).values({ key: SETTINGS_KEY, value }).onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: new Date() } });
  }

  async updateSettings(input: BackupSettingsInput) {
    const current = await this.readSettings();
    const changed = !current.automatic || current.time !== input.time || current.frequency !== input.frequency || current.weekday !== input.weekday || current.timeZone !== input.timeZone;
    await this.writeSettings({ ...input, ...(input.automatic && changed ? { enabledAt: this.now() } : {}) });
  }

  async setRecoveryPassword(password: string) {
    const salt = randomBytes(16).toString('hex');
    const recovery: RecoveryKey = { salt, key: await deriveRecoveryKey(password, salt) };
    await this.writeSettings({ sealedRecovery: sealJson(env.ENCRYPTION_KEY, recovery) });
  }

  // ---- Overview ----

  async read() {
    const [settings, rows, restores] = await Promise.all([
      this.readSettings(),
      this.db.select().from(backups).orderBy(desc(backups.madeAt)).limit(100),
      this.db.select().from(backupRestores).orderBy(desc(backupRestores.createdAt)).limit(20)
    ]);
    return {
      settings: {
        automatic: settings.automatic, frequency: settings.frequency, weekday: settings.weekday, time: settings.time, timeZone: settings.timeZone,
        keep: settings.keep, projectIds: settings.projectIds, folderPath: settings.folderPath,
        hasRecoveryPassword: settings.sealedRecovery !== null,
        nextRunAt: settings.automatic ? new Date(nextRun(settings, this.now())) : null
      },
      choosingFolder: [...this.helperWork.values()].some((work) => work.kind === 'choose-backup-folder'),
      folderProblem: this.folderProblem,
      backups: rows.map((row) => this.view(row)),
      restores
    };
  }

  /** Short state for the overview page: is there anything a person should know? */
  async summary() {
    const settings = await this.readSettings();
    const [latest] = await this.db.select().from(backups).where(eq(backups.origin, 'local')).orderBy(desc(backups.createdAt)).limit(1);
    const [good] = await this.db.select().from(backups).where(and(eq(backups.origin, 'local'), eq(backups.status, 'ready'))).orderBy(desc(backups.createdAt)).limit(1);
    const [uncopied] = settings.folderId ? await this.db.select().from(backups).where(eq(backups.copyStatus, 'failed')).orderBy(desc(backups.createdAt)).limit(1) : [];
    return {
      automatic: settings.automatic,
      lastSuccessAt: good?.madeAt ?? null,
      problem: latest?.status === 'failed' ? `The last backup failed. ${latest.errorMessage ?? ''}`.trim()
        : uncopied ? `The newest backup could not be copied to ${settings.folderPath}. ${uncopied.copyError ?? ''}`.trim()
          : null
    };
  }

  private view(row: BackupRow) {
    return {
      id: row.id, origin: row.origin, trigger: row.trigger, status: row.status, step: row.step,
      contents: row.contents as unknown as BackupContents[], sizeBytes: row.sizeBytes, checked: row.checked as unknown as BackupCheck | null, checkedAt: row.checkedAt,
      copyStatus: row.copyStatus, copyError: row.copyError, errorMessage: row.errorMessage, madeAt: row.madeAt, fileName: backupFileName(row)
    };
  }

  private async requireBackup(id: string, ...statuses: string[]): Promise<BackupRow> {
    const row = await this.db.query.backups.findFirst({ where: eq(backups.id, id) });
    if (!row) throw new BackupNotFoundError();
    if (statuses.length > 0 && !statuses.includes(row.status)) throw new BackupNotUsableError();
    return row;
  }

  private async isBusy() {
    return (await this.db.select({ id: backups.id }).from(backups).where(eq(backups.status, 'running')).limit(1)).length > 0;
  }

  private path(id: string) {
    return join(this.directory, `${id}${BACKUP_FILE_EXTENSION}`);
  }

  // ---- Making a backup ----

  async create(input: { trigger: 'manual' | 'scheduled'; projectIds: string[] | null }) {
    if (await this.isBusy()) throw new BackupRunningError();
    const settings = await this.readSettings();
    const { about, items } = await this.describeProjects(input.projectIds);
    if (about.projects.length === 0) throw new BackupNotUsableError('There is no project to back up yet.');
    const dataKey = randomBytes(32).toString('hex');
    const [row] = await this.db.insert(backups).values({
      trigger: input.trigger,
      step: 'Starting',
      madeAt: new Date(about.createdAt),
      sealedKey: sealText(env.ENCRYPTION_KEY, dataKey),
      contents: about.projects.map((project) => ({
        projectId: project.id, name: project.name, databases: project.databases.length, files: project.files.length, source: project.sourceItem !== null
      }) satisfies BackupContents) as unknown as Record<string, unknown>[]
    }).returning();

    void this.follow(row!.id, {
      kind: 'create', backupId: row!.id, dataKey, about, items,
      recovery: settings.sealedRecovery ? openJson<RecoveryKey>(env.ENCRYPTION_KEY, settings.sealedRecovery) : null
    }, async (result) => {
      await this.update(row!.id, {
        status: 'ready', step: null, sizeBytes: result.sizeBytes, sealedAbout: result.sealedAbout,
        checked: result.check as unknown as Record<string, unknown>, checkedAt: new Date(), finishedAt: new Date(),
        copyStatus: settings.folderId ? 'pending' : null
      });
      if (input.trigger === 'scheduled') await this.removeOldBackups(settings.keep);
      await this.copyPending(true);
    });
    return this.view(row!);
  }

  private async describeProjects(projectIds: string[] | null): Promise<{ about: BackupAbout; items: BackupItem[] }> {
    const rows = await this.db.select().from(projects).where(projectIds ? inArray(projects.id, projectIds) : undefined).orderBy(projects.createdAt);
    const items: BackupItem[] = [];
    const add = (item: BackupItem) => items.push(item) - 1;
    const described: BackupProject[] = [];

    for (const project of rows) {
      const services = normalizeProjectServices(project.services);
      const databaseRows = await this.db.select().from(projectDatabases).where(and(eq(projectDatabases.projectId, project.id), eq(projectDatabases.status, 'ready')));
      const links = databaseRows.length === 0 ? [] : await this.db.select().from(projectDatabaseServiceLinks).where(inArray(projectDatabaseServiceLinks.projectDatabaseId, databaseRows.map((database) => database.id)));
      const snapshotId = await this.findSourceSnapshot(project.id);
      described.push({
        id: project.id, name: project.name, slug: project.slug, sourceType: project.sourceType,
        repositoryUrl: project.gitRepositoryUrl, branch: project.defaultBranch, image: project.sourceImage,
        folderId: project.sourceFolderId, folderPath: project.sourceFolderPath, githubInstallationId: project.githubInstallationId,
        localHttps: project.localHttps, reachesHome: project.reachesHome, localAddress: localAppUrl(project.slug, project.localHttps), services,
        settings: (await this.dependencies.environmentService.list(project.id)).map(({ key, value }) => ({ key, value })),
        databases: databaseRows.map((database) => {
          const server = database.connectionHost === LEGACY_DATABASE_HOST ? 'platform' as const : 'apps' as const;
          return {
            name: database.name, envKey: database.envKey, verifyTls: database.verifyTls, databaseName: database.databaseName, username: database.username, server,
            serviceNames: links.filter((link) => link.projectDatabaseId === database.id).map((link) => link.serviceName),
            item: add({ type: 'database', databaseName: database.databaseName, username: database.username, server })
          };
        }),
        files: services.flatMap((service) => (service.volumes ?? []).map((volume) => ({
          serviceName: service.name, name: volume.name,
          item: add({ type: 'files', volumeName: volumeNameFor(project.id, service.name, volume.name), projectId: project.id })
        }))),
        sourceItem: project.sourceType === 'folder' && snapshotId ? add({ type: 'source', snapshotId }) : null,
        schedules: (await this.db.select().from(scheduledRequests).where(eq(scheduledRequests.projectId, project.id))).map(({ name, path, method, secretSetting, intervalMinutes, frequency, weekday, time, timeZone }) => ({ name, path, method, secretSetting, intervalMinutes, frequency, weekday, time, timeZone }))
      });
    }
    return { about: { version: 1, createdAt: new Date(this.now()).toISOString(), projects: described }, items };
  }

  /** The copy of the folder that the current version was built from. */
  private async findSourceSnapshot(projectId: string): Promise<string | null> {
    const [current] = await this.db.select({ id: deployments.sourceSnapshotId }).from(deployments)
      .where(and(eq(deployments.projectId, projectId), inArray(deployments.status, ['running', 'stopped']), isNotNull(deployments.sourceSnapshotId)))
      .orderBy(desc(deployments.createdAt)).limit(1);
    if (current?.id) return current.id;
    const [newest] = await this.db.select({ id: sourceSnapshots.id }).from(sourceSnapshots)
      .where(and(eq(sourceSnapshots.projectId, projectId), eq(sourceSnapshots.status, 'ready'))).orderBy(desc(sourceSnapshots.createdAt)).limit(1);
    return newest?.id ?? null;
  }

  private async removeOldBackups(keep: number) {
    const old = await this.db.select().from(backups).where(and(eq(backups.trigger, 'scheduled'), eq(backups.origin, 'local'))).orderBy(desc(backups.createdAt));
    const good = old.filter((row) => row.status === 'ready');
    for (const row of [...good.slice(keep), ...old.filter((item) => item.status === 'failed').slice(keep)]) {
      await this.discard(row);
    }
  }

  // ---- Working with existing backups ----

  async check(id: string) {
    const row = await this.requireBackup(id, 'ready');
    await this.update(id, { step: 'Checking' });
    void this.runTask({ kind: 'check', backupId: id, dataKey: openText(env.ENCRYPTION_KEY, row.sealedKey!) }, (step) => this.update(id, { step }))
      .then(({ check }) => this.update(id, { step: null, checked: check as unknown as Record<string, unknown>, checkedAt: new Date(), errorMessage: null }))
      .catch((error: unknown) => this.update(id, { step: null, checked: null, errorMessage: `The check failed: ${describe(error)}` }));
  }

  async remove(id: string) {
    const row = await this.requireBackup(id);
    if (row.status === 'running' || row.status === 'receiving' || row.step) throw new BackupRunningError();
    // From now on, its copy belongs to the person and is not deleted together with older ones.
    const { copied = [] } = await this.readCopied();
    if (copied.includes(backupFileName(row))) await this.writeCopied(copied.filter((name) => name !== backupFileName(row)));
    await this.discard(row);
  }

  /** Deletes the file on this server. A copy in the folder of the person is left alone. */
  private async discard(row: BackupRow) {
    await rm(this.path(row.id), { force: true });
    await this.db.delete(backups).where(eq(backups.id, row.id));
  }

  // ---- Restoring ----

  /** Always creates a new project next to what exists. Nothing is overwritten. */
  async restore(input: { userId: string; backupId: string; projectId: string; name: string }) {
    const row = await this.requireBackup(input.backupId, 'ready');
    const about = openJson<BackupAbout>(env.ENCRYPTION_KEY, row.sealedAbout!);
    const source = about.projects.find((project) => project.id === input.projectId);
    if (!source) throw new BackupNotFoundError();

    const slug = await this.dependencies.launchService.findFreeSlug(createSlug(input.name));
    const isOwn = row.origin === 'local';
    const project = await this.dependencies.projectsService.createProject({
      userId: input.userId, name: input.name, slug, services: source.services, sourceType: source.sourceType, localHttps: source.localHttps, reachesHome: source.reachesHome ?? false,
      defaultBranch: source.branch,
      ...(source.repositoryUrl ? { gitRepositoryUrl: source.repositoryUrl } : {}),
      ...(source.image ? { sourceImage: source.image } : {}),
      // Ids of folders and GitHub connections only mean something on the computer they come from.
      ...(source.folderPath ? { sourceFolderPath: source.folderPath, ...(isOwn && source.folderId ? { sourceFolderId: source.folderId } : {}) } : {}),
      ...(isOwn && source.githubInstallationId ? { githubInstallationId: source.githubInstallationId } : {})
    });
    const [restore] = await this.db.insert(backupRestores).values({ backupId: row.id, projectId: project.id, projectName: input.name, step: 'Preparing' }).returning();

    void this.performRestore(row, source, { ...project, userId: input.userId }, restore!.id).catch(async (error: unknown) => {
      this.dependencies.logger.error({ error, backupId: row.id }, 'restore failed');
      // Everything that belongs to the new project was created by this restore.
      await this.dependencies.projectsService.removeProject({ projectId: project.id, deleteData: true }).catch(() => undefined);
      await this.updateRestore(restore!.id, { status: 'failed', step: null, errorMessage: describe(error), finishedAt: new Date() });
    });
    return { restoreId: restore!.id, projectId: project.id };
  }

  private async performRestore(row: BackupRow, source: BackupProject, project: { id: string; slug: string; name: string; userId: string }, restoreId: string) {
    const from = { slug: source.slug, address: source.localAddress };
    const to = { slug: project.slug, address: localAppUrl(project.slug, source.localHttps) };
    for (const setting of source.settings) {
      await this.dependencies.environmentService.upsert(project.id, setting.key, rewriteAddresses(setting.value, from, to));
    }

    // Switched off: a copy must not send mails or bills next to the original.
    if (source.schedules?.length) {
      await this.db.insert(scheduledRequests).values(source.schedules.map((schedule) => ({ ...schedule, projectId: project.id, enabled: false })));
    }

    const targets: BackupRestoreTarget[] = [];
    for (const database of source.databases) {
      const created = await this.dependencies.databasesService.createProjectDatabase({
        projectId: project.id, name: database.name, serviceNames: database.serviceNames, verifyTls: database.verifyTls, ...(database.envKey ? { envKey: database.envKey } : {})
      });
      if (created.status !== 'ready') throw new BackupNotUsableError(`The database ${database.name} could not be created. ${created.statusDetail}`);
      targets.push({ item: database.item, type: 'database', databaseName: created.databaseName, username: created.username, previousUsername: database.username, roles: database.roles ?? [] });
    }
    for (const files of source.files) {
      targets.push({ item: files.item, type: 'files', volumeName: volumeNameFor(project.id, files.serviceName, files.name), projectId: project.id, projectName: project.name, serviceName: files.serviceName });
    }
    let snapshotId: string | null = null;
    if (source.sourceItem !== null) {
      snapshotId = randomUUID();
      await this.db.insert(sourceSnapshots).values({ id: snapshotId, userId: project.userId, projectId: project.id, status: 'ready', folderPath: source.folderPath, folderName: source.folderPath?.split(/[\\/]/).at(-1) ?? null });
      targets.push({ item: source.sourceItem, type: 'source', snapshotId });
    }

    await this.runTask({ kind: 'restore', backupId: row.id, dataKey: openText(env.ENCRYPTION_KEY, row.sealedKey!), targets }, (step) => this.updateRestore(restoreId, { step }));
    await this.dependencies.deploymentsService.deployAllServices({ projectId: project.id, correlationId: `restore-${restoreId}`, ...(snapshotId ? { sourceSnapshotId: snapshotId } : {}) });
    await this.updateRestore(restoreId, { status: 'done', step: null, finishedAt: new Date() });
  }

  // ---- Folder helper: copies on another drive, and files from another computer ----

  private ask(work: HelperWork, extra: { folderId?: string | null; fields?: Record<string, string> } = {}) {
    if (!this.dependencies.agent.isConnected()) throw new HostAgentOfflineError();
    const id = randomUUID();
    this.helperWork.set(id, work);
    this.dependencies.agent.enqueue({ id, kind: work.kind, folderId: extra.folderId ?? null, ...(extra.fields ? { fields: extra.fields } : {}) });
  }

  chooseFolder() {
    this.folderProblem = null;
    this.ask({ kind: 'choose-backup-folder' });
  }

  async forgetFolder() {
    await this.writeSettings({ folderId: null, folderPath: null });
    await this.db.update(backups).set({ copyStatus: null, copyError: null }).where(inArray(backups.copyStatus, ['pending', 'failed']));
  }

  async importFile() {
    if (!this.dependencies.agent.isConnected()) throw new HostAgentOfflineError();
    const [row] = await this.db.insert(backups).values({ origin: 'imported', status: 'receiving', step: 'Choose the file in the window that opened on this computer.' }).returning();
    this.ask({ kind: 'open-backup', backupId: row!.id });
    return this.view(row!);
  }

  async unlock(id: string, password: string) {
    await this.requireBackup(id, 'locked');
    if (!await this.open(id, password)) throw new BackupNotUsableError('This password does not open the backup.');
  }

  async copyNow(id: string) {
    await this.requireBackup(id, 'ready');
    if (!(await this.readSettings()).folderId) throw new BackupNotUsableError('Choose a backup folder first.');
    if (!this.dependencies.agent.isConnected()) throw new HostAgentOfflineError();
    await this.update(id, { copyStatus: 'pending', copyError: null });
    await this.copyPending(true);
  }

  private async copyPending(immediately: boolean) {
    const { folderId } = await this.readSettings();
    if (!folderId || !this.dependencies.agent.isConnected() || [...this.helperWork.values()].some((work) => work.kind === 'save-backup')) return;
    const waiting = await this.db.select().from(backups).where(and(eq(backups.status, 'ready'), inArray(backups.copyStatus, ['pending', 'failed']))).orderBy(desc(backups.createdAt));
    const next = waiting.find((row) => (row.copyStatus === 'pending' && immediately) || !row.copyAttemptedAt || this.now() - row.copyAttemptedAt.getTime() > COPY_RETRY_MS);
    if (!next) return;

    // Copies of automatic backups that were already deleted here. The helper only accepts names
    // of its own making, and only in the backup folder.
    const known = new Map((await this.db.select().from(backups)).map((row) => [backupFileName(row), row]));
    const { copied = [] } = (await this.readCopied());
    const remove = copied.filter((name) => !known.has(name));
    const spare = findSpareCopies(copied, known);
    await this.update(next.id, { copyStatus: 'copying', copyAttemptedAt: new Date(this.now()) });
    this.ask({ kind: 'save-backup', backupId: next.id, remove, spare }, { folderId, fields: { name: backupFileName(next), size: String(next.sizeBytes), remove: remove.join('|'), spare: spare.join('|') } });
  }

  private async readCopied(): Promise<{ copied?: string[] }> {
    const row = await this.db.query.platformSettings.findFirst({ where: eq(platformSettings.key, 'backup-copies') });
    return (row?.value ?? {}) as { copied?: string[] };
  }

  private async writeCopied(copied: string[]) {
    await this.db.insert(platformSettings).values({ key: 'backup-copies', value: { copied } }).onConflictDoUpdate({ target: platformSettings.key, set: { value: { copied }, updatedAt: new Date() } });
  }

  ownsHelperTask(taskId: string) {
    return this.helperWork.has(taskId);
  }

  async helperChoseFolder(taskId: string, folder: { folderId: string; path: string }) {
    if (this.helperWork.get(taskId)?.kind !== 'choose-backup-folder') throw new BackupNotFoundError();
    await this.writeSettings({ folderId: folder.folderId, folderPath: folder.path });
    await this.writeCopied([]);
    await this.db.update(backups).set({ copyStatus: 'pending', copyError: null, copyAttemptedAt: null }).where(and(eq(backups.status, 'ready'), eq(backups.origin, 'local')));
  }

  async helperReads(taskId: string): Promise<{ content: Readable; sizeBytes: number }> {
    const work = this.helperWork.get(taskId);
    if (work?.kind !== 'save-backup') throw new BackupNotFoundError();
    // Opened here, so a missing file is an error of this request and not of a stream later on.
    const file = await open(this.path(work.backupId));
    return { sizeBytes: (await file.stat()).size, content: file.createReadStream() };
  }

  async helperSends(taskId: string, content: Readable) {
    const work = this.helperWork.get(taskId);
    if (work?.kind !== 'open-backup') throw new BackupNotFoundError();
    await this.update(work.backupId, { step: 'Copying the file' });
    const path = this.path(work.backupId);
    try {
      await pipeline(content, createWriteStream(`${path}.part`, { mode: 0o600 }));
      await rename(`${path}.part`, path);
    } catch (error) {
      await rm(`${path}.part`, { force: true });
      throw error;
    }
  }

  async helperFinished(taskId: string, result: { status: 'done' | 'cancelled' | 'failed'; message?: string; removed?: string[] }) {
    const work = this.helperWork.get(taskId);
    if (!work) throw new BackupNotFoundError();
    this.helperWork.delete(taskId);

    if (work.kind === 'choose-backup-folder') {
      this.folderProblem = result.status === 'failed' ? result.message ?? 'The folder could not be used.' : null;
      if (result.status === 'done') await this.copyPending(true);
    } else if (work.kind === 'save-backup') {
      const madeRoom = (result.removed ?? []).filter((name) => work.spare.includes(name));
      if (madeRoom.length > 0) {
        await this.writeCopied(((await this.readCopied()).copied ?? []).filter((name) => !madeRoom.includes(name)));
        for (const row of await this.db.select().from(backups)) {
          if (madeRoom.includes(backupFileName(row))) await this.update(row.id, { copyStatus: 'removed' });
        }
      }
      await this.update(work.backupId, result.status === 'done' ? { copyStatus: 'copied', copyError: null } : { copyStatus: 'failed', copyError: result.message ?? 'The copy failed.' });
      if (result.status === 'done') {
        const row = await this.db.query.backups.findFirst({ where: eq(backups.id, work.backupId) });
        const removed = new Set(work.remove);
        await this.writeCopied([...((await this.readCopied()).copied ?? []).filter((name) => !removed.has(name)), ...(row ? [backupFileName(row)] : [])]);
        await this.copyPending(true);
      }
    } else if (result.status === 'done') {
      void this.open(work.backupId).catch(() => undefined);
    } else {
      await rm(this.path(work.backupId), { force: true });
      if (result.status === 'cancelled') await this.db.delete(backups).where(eq(backups.id, work.backupId));
      else await this.update(work.backupId, { status: 'failed', step: null, errorMessage: result.message ?? 'The file could not be read.', finishedAt: new Date() });
    }
  }

  /** Returns false when the password was wrong. */
  private async open(id: string, password?: string): Promise<boolean> {
    await this.update(id, { step: 'Reading the backup' });
    try {
      const result = await this.runTask({ kind: 'open', backupId: id, ...(password ? { password } : {}) }, () => undefined);
      if (result.state !== 'open') {
        await this.update(id, { status: 'locked', step: null });
        return result.state === 'locked';
      }
      const about = openJson<BackupAbout>(env.ENCRYPTION_KEY, result.sealedAbout);
      await this.update(id, {
        status: 'ready', step: null, sealedKey: result.sealedDataKey, sealedAbout: result.sealedAbout, sizeBytes: result.sizeBytes, madeAt: new Date(about.createdAt), finishedAt: new Date(),
        contents: about.projects.map((project) => ({ projectId: project.id, name: project.name, databases: project.databases.length, files: project.files.length, source: project.sourceItem !== null })) as unknown as Record<string, unknown>[]
      });
      return true;
    } catch (error) {
      await rm(this.path(id), { force: true });
      await this.update(id, { status: 'failed', step: null, errorMessage: describe(error), finishedAt: new Date() });
      throw error;
    }
  }

  // ---- Talking to the worker ----

  private async runTask<Kind extends BackupTaskInput['kind']>(input: Extract<BackupTaskInput, { kind: Kind }>, onStep: (step: string) => unknown): Promise<BackupTaskResult[Kind]> {
    const taskId = await this.dependencies.runtime.startBackupTask(input);
    let step = '';
    for (let silent = 0; ;) {
      await new Promise((done) => setTimeout(done, TASK_POLL_MS));
      const task = await this.dependencies.runtime.getBackupTask(taskId).catch((error: unknown) => {
        // The worker may be busy for a moment. An unknown task means that it was restarted.
        if (error instanceof DomainError && error.statusCode === 404) throw new BackupNotUsableError('The work was interrupted because Vcloudrunner was restarted. Try again.');
        silent += 1;
        if (silent > 60) throw error;
        return null;
      });
      if (!task) continue;
      silent = 0;
      if (task.state === 'done') return task.result as BackupTaskResult[Kind];
      if (task.state === 'failed') throw new BackupNotUsableError(task.error?.message ?? 'The work failed.');
      if (task.step !== step) {
        step = task.step;
        await onStep(step);
      }
    }
  }

  private async follow(id: string, input: Extract<BackupTaskInput, { kind: 'create' }>, onDone: (result: BackupTaskResult['create']) => Promise<void>) {
    try {
      await onDone(await this.runTask(input, (step) => this.update(id, { step })));
    } catch (error) {
      this.dependencies.logger.error({ error, backupId: id }, 'backup failed');
      await this.update(id, { status: 'failed', step: null, errorMessage: describe(error), finishedAt: new Date() }).catch(() => undefined);
    }
  }

  private async update(id: string, values: Partial<typeof backups.$inferInsert>) {
    await this.db.update(backups).set(values).where(eq(backups.id, id));
  }

  private async updateRestore(id: string, values: Partial<typeof backupRestores.$inferInsert>) {
    await this.db.update(backupRestores).set(values).where(eq(backupRestores.id, id));
  }
}

function describe(error: unknown) {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1_000);
}
