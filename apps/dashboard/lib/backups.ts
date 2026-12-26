import type { BackupCheck } from '@vcloudrunner/shared-types';

export interface BackupContents {
  projectId: string;
  name: string;
  databases: number;
  files: number;
  source: boolean;
}

export interface Backup {
  id: string;
  origin: 'local' | 'imported';
  trigger: 'manual' | 'scheduled';
  status: 'receiving' | 'locked' | 'running' | 'ready' | 'failed';
  step: string | null;
  contents: BackupContents[];
  sizeBytes: number;
  checked: BackupCheck | null;
  checkedAt: string | null;
  copyStatus: 'pending' | 'copying' | 'copied' | 'failed' | 'removed' | null;
  copyError: string | null;
  errorMessage: string | null;
  madeAt: string;
  fileName: string;
}

export interface BackupSettings {
  automatic: boolean;
  frequency: 'daily' | 'weekly';
  weekday: number;
  time: string;
  timeZone: string;
  keep: number;
  projectIds: string[] | null;
  folderPath: string | null;
  hasRecoveryPassword: boolean;
  nextRunAt: string | null;
}

export interface BackupRestore {
  id: string;
  backupId: string | null;
  projectId: string | null;
  projectName: string;
  status: 'running' | 'done' | 'failed';
  step: string | null;
  errorMessage: string | null;
  createdAt: string;
}

export interface BackupsState {
  settings: BackupSettings;
  choosingFolder: boolean;
  folderProblem: string | null;
  backups: Backup[];
  restores: BackupRestore[];
}

export interface BackupSummary {
  automatic: boolean;
  lastSuccessAt: string | null;
  problem: string | null;
}

const DAY_MS = 24 * 60 * 60_000;

/** Whether the newest backup is so old that somebody should know. The computer may be off for some days. */
export function remindOfBackup({ automatic, lastSuccessAt }: Pick<BackupSummary, 'automatic' | 'lastSuccessAt'>, now = Date.now()) {
  return lastSuccessAt !== null && now - Date.parse(lastSuccessAt) > (automatic ? 9 : 7) * DAY_MS;
}

export function isActive(backup: Backup) {
  return backup.step !== null || backup.copyStatus === 'copying';
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function describeContents(contents: BackupContents[]): string {
  const databases = contents.reduce((sum, item) => sum + item.databases, 0);
  const files = contents.reduce((sum, item) => sum + item.files, 0);
  return [
    contents.length <= 3 ? contents.map((item) => item.name).join(', ') : plural(contents.length, 'project', 'projects'),
    ...(databases > 0 ? [plural(databases, 'database', 'databases')] : []),
    ...(files > 0 ? [plural(files, 'folder with files', 'folders with files')] : [])
  ].filter(Boolean).join(', ');
}

export function describeCheck(check: BackupCheck | null): string {
  if (!check) {
    return 'Not checked yet';
  }
  const tables = check.databases.reduce((sum, database) => sum + database.tables, 0);
  const parts = [
    ...(check.databases.length > 0 ? [`${plural(check.databases.length, 'database', 'databases')} with ${plural(tables, 'table', 'tables')} restored as a test`] : []),
    ...(check.files > 0 ? [`${plural(check.files, 'file', 'files')} read`] : [])
  ];
  return parts.length > 0 ? `${parts.join(', ')}` : 'The file is complete and readable';
}

/** The state of a copy outside of this server, or null when no folder was chosen. */
export function describeCopy(backup: Backup): string | null {
  switch (backup.copyStatus) {
    case 'copied': return 'Copied to the backup folder';
    case 'copying': return 'Is being copied to the backup folder';
    case 'pending': return 'Waits to be copied';
    case 'failed': return backup.copyError ?? 'Could not be copied';
    case 'removed': return 'Deleted from the backup folder, to make room for a newer one';
    default: return null;
  }
}
