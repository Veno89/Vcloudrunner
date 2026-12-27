import type {
  DeploymentStage,
  DeploymentStatus,
  HostMetrics,
  ProjectServiceDefinition,
  ProjectSourceType,
  ProjectVisibility,
  RuntimeAppState,
  RuntimeSystemState,
  WaitingChanges
} from '@vcloudrunner/shared-types';
import type { ProjectAnalysis } from '@vcloudrunner/project-analyzer';

import type { ScheduledRequestInput } from './schedules';

export interface DeploymentSummary {
  id: string;
  status: DeploymentStatus;
  stage: DeploymentStage | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  canRollBack: boolean;
}

export interface HostedService {
  name: string;
  kind: 'web' | 'worker';
  exposure: 'public' | 'internal';
  framework: string | null;
  current: DeploymentSummary | null;
  latest: DeploymentSummary | null;
  runtime: RuntimeAppState | null;
}

export interface HostedProject {
  id: string;
  name: string;
  slug: string;
  sourceType: ProjectSourceType;
  sourceLabel: string;
  sourceFolderKnown: boolean;
  visibility: ProjectVisibility;
  localHttps: boolean;
  autoDeploy: { enabled: boolean; checkedAt: string | null; error: string | null };
  addresses: { local: string | null; network: string[]; public: string[] };
  services: HostedService[];
  /** Only known when a single project was loaded. */
  waitingChanges?: WaitingChanges | null;
  /** False when it runs, but its page does not open. */
  answering?: boolean | null;
  /** Other devices have to enter a password. */
  hasPassword?: boolean;
  /** The application may use devices in the home network and programs on this computer. */
  reachesHome?: boolean;
  createdAt: string;
}

export interface PlatformOverview {
  /** A tested version of Vcloudrunner that is not installed yet. */
  newVersion?: { id: string; title: string; date: string } | null;
  /** The day when security fixes were last installed, if that is too long ago. */
  fixesOverdueSince?: string | null;
  host: HostMetrics | null;
  folderHelperConnected: boolean;
  system: RuntimeSystemState | null;
  projects: HostedProject[];
}

export type FolderImportStatus = 'pending' | 'choosing' | 'fetching' | 'receiving' | 'ready' | 'unchanged' | 'cancelled' | 'failed';

export interface FolderImport {
  id: string;
  projectId: string | null;
  status: FolderImportStatus;
  folderName: string | null;
  folderPath: string | null;
  fileCount: number;
  sizeBytes: number;
  analysis: ProjectAnalysis | null;
  report: { ignoredFiles: number; withheldFiles: number; privateFiles: string[]; unreadableFiles: number; newCommits?: number | null; changedFiles?: number } | null;
  existingProjects: Array<{ id: string; name: string }>;
  folderSettings: Array<{ key: string; pointsToThisComputer: boolean }>;
  error: { code: string; message: string } | null;
}

export type LaunchSetting =
  | { key: string; from: 'value'; value: string }
  | { key: string; from: 'generated' | 'folder' | 'app-url' };

export interface LaunchRequest {
  name: string;
  source:
    | { type: 'folder'; importId: string }
    | { type: 'git'; repositoryUrl: string; branch: string; githubInstallationId?: number }
    | { type: 'image'; image: string };
  services: ProjectServiceDefinition[];
  settings: LaunchSetting[];
  databases: Array<{ name: string; envKey: string; serviceNames: string[]; verifyTls?: boolean }>;
  redis?: { envKey: string };
  schedules?: ScheduledRequestInput[];
  localHttps?: boolean;
}

/** A project as it is stored, with everything that can be configured. */
export interface ProjectDetails {
  id: string;
  name: string;
  slug: string;
  sourceType: ProjectSourceType;
  defaultBranch: string;
  gitRepositoryUrl: string | null;
  sourceImage: string | null;
  services: ProjectServiceDefinition[];
}

export interface ProjectDatabase {
  id: string;
  name: string;
  status: 'pending_config' | 'provisioning' | 'ready' | 'failed';
  statusDetail: string;
  verifyTls?: boolean;
  healthStatus: 'unknown' | 'healthy' | 'unreachable' | 'credentials_invalid' | 'failing';
  healthStatusDetail: string;
  serviceNames: string[];
}

/** One version, or one attempt to make one. */
export interface DeploymentRecord {
  id: string;
  serviceName: string;
  status: DeploymentStatus;
  stage: DeploymentStage | null;
  commitSha: string | null;
  imageTag: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  metadata: Record<string, unknown> | null;
}
