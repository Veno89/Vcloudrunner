import type { ProjectServiceDefinition } from './index.js';
import type { ProjectSourceType } from './hosting.js';

/** A role that a project created in PostgreSQL next to its own user. */
export interface BackupDatabaseRole {
  name: string;
  canLogin: boolean;
  /** The stored verifier, never the password itself. */
  passwordHash: string | null;
  memberOf: string[];
  canConnect: boolean;
}

export interface BackupDatabase {
  name: string;
  envKey: string | null;
  verifyTls: boolean;
  serviceNames: string[];
  databaseName: string;
  username: string;
  /** Early versions kept application databases on the server of the platform. */
  server: 'apps' | 'platform';
  roles?: BackupDatabaseRole[];
  /** Position of its content in the backup. */
  item: number;
}

export interface BackupProject {
  id: string;
  name: string;
  slug: string;
  sourceType: ProjectSourceType;
  repositoryUrl: string | null;
  branch: string;
  image: string | null;
  folderId: string | null;
  folderPath: string | null;
  githubInstallationId: number | null;
  localHttps: boolean;
  /** Missing in backups of earlier versions. */
  reachesHome?: boolean;
  /** Where the application could be opened when the backup was made. */
  localAddress: string;
  services: ProjectServiceDefinition[];
  settings: Array<{ key: string; value: string }>;
  databases: BackupDatabase[];
  files: Array<{ serviceName: string; name: string; item: number }>;
  sourceItem: number | null;
  schedules?: Array<{
    name: string; path: string; method: 'GET' | 'POST'; secretSetting: string | null; intervalMinutes: number | null;
    frequency: 'daily' | 'weekly' | null; weekday: number; time: string | null; timeZone: string;
  }>;
}

/** Everything needed to build the projects again. Contains secrets, so it only exists encrypted. */
export interface BackupAbout {
  version: 1;
  createdAt: string;
  projects: BackupProject[];
}

export type BackupItem =
  | { type: 'database'; databaseName: string; username: string; server: 'apps' | 'platform' }
  | { type: 'files'; volumeName: string; projectId: string }
  | { type: 'source'; snapshotId: string };

export interface BackupItemResult {
  bytes: number;
  sha256: string;
  /** Nothing was stored yet, for example because the application never ran. */
  missing?: boolean;
}

export type BackupRestoreTarget =
  | { item: number; type: 'database'; databaseName: string; username: string; previousUsername: string; roles: BackupDatabaseRole[] }
  | { item: number; type: 'files'; volumeName: string; projectId: string; projectName: string; serviceName: string }
  | { item: number; type: 'source'; snapshotId: string };

export interface RecoveryKey {
  salt: string;
  key: string;
}

export interface BackupCheck {
  databases: Array<{ databaseName: string; tables: number }>;
  files: number;
}

export type BackupTaskInput =
  | { kind: 'create'; backupId: string; dataKey: string; recovery: RecoveryKey | null; about: BackupAbout; items: BackupItem[] }
  | { kind: 'check'; backupId: string; dataKey: string }
  /** Opens a file that came from elsewhere. Without a password only the key of this server is tried. */
  | { kind: 'open'; backupId: string; password?: string }
  | { kind: 'restore'; backupId: string; dataKey: string; targets: BackupRestoreTarget[] };

export interface BackupTaskResult {
  create: { sizeBytes: number; sealedAbout: string; check: BackupCheck };
  check: { check: BackupCheck };
  open: { state: 'locked' | 'wrong-password' } | { state: 'open'; sealedDataKey: string; sealedAbout: string; sizeBytes: number };
  restore: Record<string, never>;
}

export interface BackupTaskState {
  state: 'running' | 'done' | 'failed';
  step: string;
  result?: unknown;
  error?: { code: string; message: string };
}

export const BACKUP_FILE_EXTENSION = '.vcrbackup';

/** The storage of a service, named so that it can be found without asking Docker. */
export function volumeNameFor(projectId: string, serviceName: string, volume: string) {
  return `vcloudrunner-data-${projectId.slice(0, 13)}-${serviceName}-${volume}`;
}
