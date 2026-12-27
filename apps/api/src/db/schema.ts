import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar
} from 'drizzle-orm/pg-core';
import {
  DEFAULT_PROJECT_SERVICE_NAME,
  createDefaultProjectServices,
  type DeploymentStage,
  type ProjectServiceDefinition,
  type ProjectSourceType,
  type ProjectVisibility
} from '@vcloudrunner/shared-types';

export type SourceSnapshotStatus = 'pending' | 'choosing' | 'fetching' | 'receiving' | 'ready' | 'unchanged' | 'cancelled' | 'failed';

export const deploymentStatus = pgEnum('deployment_status', [
  'queued',
  'building',
  'running',
  'failed',
  'stopped',
  'superseded'
]);

export const projectMemberRole = pgEnum('project_member_role', [
  'viewer',
  'editor',
  'admin'
]);

export const projectInvitationStatus = pgEnum('project_invitation_status', [
  'pending',
  'accepted',
  'cancelled'
]);

export const projectDatabaseEngine = pgEnum('project_database_engine', [
  'postgres'
]);

export const projectDatabaseStatus = pgEnum('project_database_status', [
  'pending_config',
  'provisioning',
  'ready',
  'failed'
]);

export const projectDatabaseHealthStatus = pgEnum('project_database_health_status', [
  'unknown',
  'healthy',
  'unreachable',
  'credentials_invalid',
  'failing'
]);

export const projectDatabaseBackupMode = pgEnum('project_database_backup_mode', [
  'none',
  'external'
]);

export const projectDatabaseBackupSchedule = pgEnum('project_database_backup_schedule', [
  'daily',
  'weekly',
  'monthly',
  'custom'
]);

export const projectDatabaseEventKind = pgEnum('project_database_event_kind', [
  'provisioning',
  'runtime_health',
  'credentials',
  'backup_policy',
  'recovery_check',
  'backup_operation',
  'restore_operation',
  'backup_artifact',
  'restore_request'
]);

export const projectDatabaseOperationKind = pgEnum('project_database_operation_kind', [
  'backup',
  'restore'
]);

export const projectDatabaseOperationStatus = pgEnum('project_database_operation_status', [
  'succeeded',
  'failed'
]);

export const projectDatabaseBackupArtifactStorageProvider = pgEnum(
  'project_database_backup_artifact_storage_provider',
  ['s3', 'gcs', 'azure', 'local', 'other']
);

export const projectDatabaseBackupArtifactIntegrityStatus = pgEnum(
  'project_database_backup_artifact_integrity_status',
  ['unknown', 'verified', 'failed']
);

export const projectDatabaseBackupArtifactLifecycleStatus = pgEnum(
  'project_database_backup_artifact_lifecycle_status',
  ['active', 'archived', 'purged']
);

export const projectDatabaseRestoreRequestStatus = pgEnum(
  'project_database_restore_request_status',
  ['requested', 'in_progress', 'succeeded', 'failed', 'cancelled']
);

export const projectDatabaseRestoreRequestApprovalStatus = pgEnum(
  'project_database_restore_request_approval_status',
  ['pending', 'approved', 'rejected']
);

export const projectDomainOwnershipStatus = pgEnum('project_domain_ownership_status', [
  'managed',
  'verified',
  'pending',
  'mismatch',
  'unknown'
]);

export const projectDomainVerificationStatus = pgEnum('project_domain_verification_status', [
  'managed',
  'verified',
  'pending',
  'mismatch',
  'unknown'
]);

export const projectDomainTlsStatus = pgEnum('project_domain_tls_status', [
  'ready',
  'pending',
  'invalid',
  'unknown'
]);

export const projectDomainEventKind = pgEnum('project_domain_event_kind', [
  'ownership',
  'tls',
  'certificate',
  'certificate_trust',
  'certificate_path_validity',
  'certificate_identity',
  'certificate_attention',
  'certificate_chain'
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 320 }).notNull(),
  name: varchar('name', { length: 128 }).notNull(),
  passwordHash: text('password_hash'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  usersEmailUnique: uniqueIndex('users_email_unique').on(table.email)
}));

export const githubInstallations = pgTable('github_installations', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  installationId: integer('installation_id').notNull(),
  accountLogin: varchar('account_login', { length: 255 }).notNull(),
  accountType: varchar('account_type', { length: 32 }).notNull().default('User'),
  permissions: jsonb('permissions').$type<Record<string, string>>().notNull().default({}),
  installedAt: timestamp('installed_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  githubInstallationsUserIdIdx: index('github_installations_user_id_idx').on(table.userId),
  githubInstallationsInstallationIdUnique: uniqueIndex('github_installations_installation_id_unique').on(table.installationId)
}));

export const apiTokens = pgTable('api_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  token: text('token'),
  tokenHash: text('token_hash').notNull(),
  tokenLast4: varchar('token_last4', { length: 4 }).notNull(),
  role: varchar('role', { length: 16 }).notNull().default('user'),
  scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
  label: varchar('label', { length: 128 }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  apiTokensTokenUnique: uniqueIndex('api_tokens_token_unique').on(table.token),
  apiTokensTokenHashUnique: uniqueIndex('api_tokens_token_hash_unique').on(table.tokenHash),
  apiTokensUserIdIdx: index('api_tokens_user_id_idx').on(table.userId)
}));

export const projects = pgTable('projects', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id),
  name: varchar('name', { length: 64 }).notNull(),
  slug: varchar('slug', { length: 64 }).notNull(),
  sourceType: varchar('source_type', { length: 16 }).$type<ProjectSourceType>().notNull().default('git'),
  sourceFolderId: varchar('source_folder_id', { length: 64 }),
  sourceFolderPath: text('source_folder_path'),
  sourceImage: text('source_image'),
  gitRepositoryUrl: text('git_repository_url'),
  defaultBranch: varchar('default_branch', { length: 255 }).notNull().default('main'),
  githubInstallationId: integer('github_installation_id'),
  services: jsonb('services').$type<ProjectServiceDefinition[]>().notNull().default(createDefaultProjectServices()),
  visibility: varchar('visibility', { length: 16 }).$type<ProjectVisibility>().notNull().default('local'),
  networkPort: integer('network_port'),
  localHttps: boolean('local_https').notNull().default(false),
  /** Other devices have to enter a password before the application sees them. */
  accessPasswordHash: text('access_password_hash'),
  /** The application may use devices in the home network and programs on this computer. */
  reachesHome: boolean('reaches_home').notNull().default(false),
  /** Deploys new commits of the branch by itself. */
  autoDeploy: boolean('auto_deploy').notNull().default(false),
  autoDeployCommit: varchar('auto_deploy_commit', { length: 64 }),
  autoDeployError: text('auto_deploy_error'),
  autoDeployCheckedAt: timestamp('auto_deploy_checked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectsSlugUnique: uniqueIndex('projects_slug_unique').on(table.slug),
  projectsUserIdIdx: index('projects_user_id_idx').on(table.userId),
  projectsNetworkPortUnique: uniqueIndex('projects_network_port_unique').on(table.networkPort)
}));

export const sourceSnapshots = pgTable('source_snapshots', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  folderId: varchar('folder_id', { length: 64 }),
  folderName: varchar('folder_name', { length: 255 }),
  folderPath: text('folder_path'),
  status: varchar('status', { length: 16 }).$type<SourceSnapshotStatus>().notNull().default('pending'),
  fileCount: integer('file_count').notNull().default(0),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
  contentHash: varchar('content_hash', { length: 64 }),
  analysis: jsonb('analysis').$type<Record<string, unknown>>(),
  report: jsonb('report').$type<Record<string, unknown>>(),
  sealedEnv: text('sealed_env'),
  errorCode: varchar('error_code', { length: 64 }),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  sourceSnapshotsProjectIdIdx: index('source_snapshots_project_id_idx').on(table.projectId),
  sourceSnapshotsUserIdIdx: index('source_snapshots_user_id_idx').on(table.userId)
}));

export const resourceSamples = pgTable('resource_samples', {
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sampledAt: timestamp('sampled_at', { withTimezone: true }).defaultNow().notNull(),
  cpuPercent: real('cpu_percent'),
  memoryBytes: bigint('memory_bytes', { mode: 'number' }).notNull()
}, (table) => ({
  resourceSamplesPk: primaryKey({ columns: [table.projectId, table.sampledAt], name: 'resource_samples_pk' })
}));

export const scheduledRequests = pgTable('scheduled_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 64 }).notNull(),
  path: text('path').notNull(),
  method: varchar('method', { length: 8 }).$type<'GET' | 'POST'>().notNull().default('GET'),
  secretSetting: varchar('secret_setting', { length: 255 }),
  intervalMinutes: integer('interval_minutes'),
  frequency: varchar('frequency', { length: 16 }).$type<'daily' | 'weekly'>(),
  weekday: integer('weekday').notNull().default(1),
  time: varchar('time', { length: 5 }),
  timeZone: varchar('time_zone', { length: 64 }).notNull().default('UTC'),
  enabled: boolean('enabled').notNull().default(true),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  lastStatus: integer('last_status'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  scheduledRequestsNextRunIdx: index('scheduled_requests_next_run_idx').on(table.enabled, table.nextRunAt)
}));

export const platformSettings = pgTable('platform_settings', {
  key: varchar('key', { length: 64 }).primaryKey(),
  value: jsonb('value').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
});

export type BackupStatus = 'receiving' | 'locked' | 'running' | 'ready' | 'failed';

export const backups = pgTable('backups', {
  id: uuid('id').defaultRandom().primaryKey(),
  origin: varchar('origin', { length: 16 }).$type<'local' | 'imported'>().notNull().default('local'),
  trigger: varchar('trigger', { length: 16 }).$type<'manual' | 'scheduled'>().notNull().default('manual'),
  status: varchar('status', { length: 16 }).$type<BackupStatus>().notNull().default('running'),
  /** What is happening right now, in words for the dashboard. */
  step: text('step'),
  contents: jsonb('contents').$type<Array<Record<string, unknown>>>().notNull().default([]),
  sealedKey: text('sealed_key'),
  sealedAbout: text('sealed_about'),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
  checked: jsonb('checked').$type<Record<string, unknown>>(),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  copyStatus: varchar('copy_status', { length: 16 }).$type<'pending' | 'copying' | 'copied' | 'failed' | 'removed'>(),
  copyError: text('copy_error'),
  copyAttemptedAt: timestamp('copy_attempted_at', { withTimezone: true }),
  errorMessage: text('error_message'),
  madeAt: timestamp('made_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
}, (table) => ({
  backupsCreatedAtIdx: index('backups_created_at_idx').on(table.createdAt)
}));

export const backupRestores = pgTable('backup_restores', {
  id: uuid('id').defaultRandom().primaryKey(),
  backupId: uuid('backup_id').references(() => backups.id, { onDelete: 'set null' }),
  projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
  projectName: varchar('project_name', { length: 64 }).notNull(),
  status: varchar('status', { length: 16 }).$type<'running' | 'done' | 'failed'>().notNull().default('running'),
  step: text('step'),
  errorMessage: text('error_message'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
});

export const deployments = pgTable('deployments', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  serviceName: varchar('service_name', { length: 32 }).notNull().default(DEFAULT_PROJECT_SERVICE_NAME),
  status: deploymentStatus('status').notNull().default('queued'),
  stage: varchar('stage', { length: 24 }).$type<DeploymentStage>(),
  imageTag: varchar('image_tag', { length: 255 }),
  sourceSnapshotId: uuid('source_snapshot_id').references(() => sourceSnapshots.id, { onDelete: 'set null' }),
  errorCode: varchar('error_code', { length: 64 }),
  errorMessage: text('error_message'),
  commitSha: varchar('commit_sha', { length: 64 }),
  branch: varchar('branch', { length: 255 }),
  buildLogsUrl: text('build_logs_url'),
  runtimeUrl: text('runtime_url'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  finishedAt: timestamp('finished_at', { withTimezone: true })
}, (table) => ({
  deploymentsProjectIdIdx: index('deployments_project_id_idx').on(table.projectId),
  deploymentsProjectServiceNameIdx: index('deployments_project_service_name_idx').on(table.projectId, table.serviceName),
  deploymentsStatusIdx: index('deployments_status_idx').on(table.status),
  /** At most one deployment of a service waits or builds. The API relies on this. */
  deploymentsSingleActiveIdx: uniqueIndex('deployments_project_service_single_active_idx').on(table.projectId, table.serviceName).where(sql`${table.status} in ('queued', 'building')`)
}));

export const environmentVariables = pgTable('environment_variables', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  key: varchar('key', { length: 255 }).notNull(),
  encryptedValue: text('encrypted_value').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  envProjectIdIdx: index('env_project_id_idx').on(table.projectId),
  envProjectKeyUnique: uniqueIndex('env_project_key_unique').on(table.projectId, table.key)
}));

export const containers = pgTable('containers', {
  id: uuid('id').defaultRandom().primaryKey(),
  deploymentId: uuid('deployment_id').notNull().references(() => deployments.id),
  containerId: varchar('container_id', { length: 128 }).notNull(),
  image: varchar('image', { length: 255 }).notNull(),
  internalPort: integer('internal_port').notNull(),
  hostPort: integer('host_port'),
  isHealthy: boolean('is_healthy').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  containersDeploymentUnique: uniqueIndex('containers_deployment_unique').on(table.deploymentId),
  containersContainerIdUnique: uniqueIndex('containers_container_id_unique').on(table.containerId)
}));

export const domains = pgTable('domains', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id),
  deploymentId: uuid('deployment_id').references(() => deployments.id),
  host: varchar('host', { length: 255 }).notNull(),
  targetPort: integer('target_port').notNull(),
  verificationToken: varchar('verification_token', { length: 96 }),
  verificationStatus: projectDomainVerificationStatus('verification_status'),
  verificationDetail: text('verification_detail'),
  verificationCheckedAt: timestamp('verification_checked_at', { withTimezone: true }),
  verificationStatusChangedAt: timestamp('verification_status_changed_at', { withTimezone: true }),
  verificationVerifiedAt: timestamp('verification_verified_at', { withTimezone: true }),
  ownershipStatus: projectDomainOwnershipStatus('ownership_status'),
  ownershipDetail: text('ownership_detail'),
  tlsStatus: projectDomainTlsStatus('tls_status'),
  tlsDetail: text('tls_detail'),
  certificateValidFrom: timestamp('certificate_valid_from', { withTimezone: true }),
  certificateValidTo: timestamp('certificate_valid_to', { withTimezone: true }),
  certificateSubjectName: text('certificate_subject_name'),
  certificateIssuerName: text('certificate_issuer_name'),
  certificateSubjectAltNames: jsonb('certificate_subject_alt_names').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  certificateChainSubjects: jsonb('certificate_chain_subjects').$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  certificateChainEntries: jsonb('certificate_chain_entries').$type<Array<{
    subjectName: string | null;
    issuerName: string | null;
    fingerprintSha256: string | null;
    serialNumber: string | null;
    isSelfIssued: boolean;
    validFrom?: Date | null;
    validTo?: Date | null;
  }>>().notNull().default(sql`'[]'::jsonb`),
  certificateRootSubjectName: text('certificate_root_subject_name'),
  certificateChainChangedAt: timestamp('certificate_chain_changed_at', { withTimezone: true }),
  certificateChainObservedCount: integer('certificate_chain_observed_count').notNull().default(0),
  certificateChainLastHealthyAt: timestamp('certificate_chain_last_healthy_at', { withTimezone: true }),
  certificateLastHealthyChainEntries: jsonb('certificate_last_healthy_chain_entries').$type<Array<{
    subjectName: string | null;
    issuerName: string | null;
    fingerprintSha256: string | null;
    serialNumber: string | null;
    isSelfIssued: boolean;
    validFrom?: Date | null;
    validTo?: Date | null;
  }>>().notNull().default(sql`'[]'::jsonb`),
  certificatePathValidityChangedAt: timestamp('certificate_path_validity_changed_at', { withTimezone: true }),
  certificatePathValidityObservedCount: integer('certificate_path_validity_observed_count').notNull().default(0),
  certificatePathValidityLastHealthyAt: timestamp('certificate_path_validity_last_healthy_at', { withTimezone: true }),
  certificateValidationReason: varchar('certificate_validation_reason', { length: 64 }),
  certificateFingerprintSha256: varchar('certificate_fingerprint_sha256', { length: 128 }),
  certificateSerialNumber: varchar('certificate_serial_number', { length: 128 }),
  certificateFirstObservedAt: timestamp('certificate_first_observed_at', { withTimezone: true }),
  certificateChangedAt: timestamp('certificate_changed_at', { withTimezone: true }),
  certificateLastRotatedAt: timestamp('certificate_last_rotated_at', { withTimezone: true }),
  certificateGuidanceChangedAt: timestamp('certificate_guidance_changed_at', { withTimezone: true }),
  certificateGuidanceObservedCount: integer('certificate_guidance_observed_count').notNull().default(0),
  diagnosticsCheckedAt: timestamp('diagnostics_checked_at', { withTimezone: true }),
  ownershipStatusChangedAt: timestamp('ownership_status_changed_at', { withTimezone: true }),
  tlsStatusChangedAt: timestamp('tls_status_changed_at', { withTimezone: true }),
  ownershipVerifiedAt: timestamp('ownership_verified_at', { withTimezone: true }),
  tlsReadyAt: timestamp('tls_ready_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  domainsHostUnique: uniqueIndex('domains_host_unique').on(table.host)
}));

export const projectDomainEvents = pgTable('project_domain_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  domainId: uuid('domain_id').notNull().references(() => domains.id, { onDelete: 'cascade' }),
  kind: projectDomainEventKind('kind').notNull(),
  previousStatus: varchar('previous_status', { length: 32 }),
  nextStatus: varchar('next_status', { length: 32 }).notNull(),
  detail: text('detail').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDomainEventsDomainCreatedIdx: index('project_domain_events_domain_created_idx')
    .on(table.domainId, table.createdAt),
  projectDomainEventsProjectCreatedIdx: index('project_domain_events_project_created_idx')
    .on(table.projectId, table.createdAt)
}));

export const deploymentLogs = pgTable('deployment_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  deploymentId: uuid('deployment_id').notNull().references(() => deployments.id),
  level: varchar('level', { length: 16 }).notNull().default('info'),
  message: text('message').notNull(),
  timestamp: timestamp('timestamp', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  deploymentLogsDeploymentIdIdx: index('deployment_logs_deployment_id_idx').on(table.deploymentId)
}));

export const projectMembers = pgTable('project_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: projectMemberRole('role').notNull().default('viewer'),
  invitedBy: uuid('invited_by').references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectMembersProjectUserUnique: uniqueIndex('project_members_project_user_unique').on(table.projectId, table.userId),
  projectMembersUserIdIdx: index('project_members_user_id_idx').on(table.userId)
}));

export const projectInvitations = pgTable('project_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  email: varchar('email', { length: 320 }).notNull(),
  claimToken: varchar('claim_token', { length: 64 }).notNull(),
  role: projectMemberRole('role').notNull().default('viewer'),
  status: projectInvitationStatus('status').notNull().default('pending'),
  invitedBy: uuid('invited_by').references(() => users.id),
  acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectInvitationsProjectIdIdx: index('project_invitations_project_id_idx').on(table.projectId),
  projectInvitationsClaimTokenUnique: uniqueIndex('project_invitations_claim_token_unique').on(table.claimToken),
  projectInvitationsProjectEmailPendingUnique: uniqueIndex('project_invitations_project_email_pending_unique')
    .on(table.projectId, table.email)
    .where(sql`${table.status} = 'pending'`),
  projectInvitationsProjectStatusIdx: index('project_invitations_project_status_idx')
    .on(table.projectId, table.status, table.updatedAt)
}));

export const projectDatabases = pgTable('project_databases', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  engine: projectDatabaseEngine('engine').notNull().default('postgres'),
  name: varchar('name', { length: 48 }).notNull(),
  status: projectDatabaseStatus('status').notNull().default('pending_config'),
  statusDetail: text('status_detail').notNull().default(''),
  databaseName: varchar('database_name', { length: 63 }).notNull(),
  username: varchar('username', { length: 63 }).notNull(),
  encryptedPassword: text('encrypted_password').notNull(),
  /** Setting that receives the complete address, usually DATABASE_URL. */
  envKey: varchar('env_key', { length: 255 }),
  /** Applications connect with TLS and check the identity of the database server. */
  verifyTls: boolean('verify_tls').notNull().default(false),
  connectionHost: varchar('connection_host', { length: 255 }),
  connectionPort: integer('connection_port'),
  connectionSslMode: varchar('connection_ssl_mode', { length: 16 }),
  healthStatus: projectDatabaseHealthStatus('health_status').notNull().default('unknown'),
  healthStatusDetail: text('health_status_detail').notNull().default('Health checks have not run yet.'),
  healthStatusChangedAt: timestamp('health_status_changed_at', { withTimezone: true }),
  lastHealthCheckAt: timestamp('last_health_check_at', { withTimezone: true }),
  lastHealthyAt: timestamp('last_healthy_at', { withTimezone: true }),
  lastHealthErrorAt: timestamp('last_health_error_at', { withTimezone: true }),
  consecutiveHealthCheckFailures: integer('consecutive_health_check_failures').notNull().default(0),
  credentialsRotatedAt: timestamp('credentials_rotated_at', { withTimezone: true }),
  backupMode: projectDatabaseBackupMode('backup_mode').notNull().default('none'),
  backupSchedule: projectDatabaseBackupSchedule('backup_schedule'),
  backupRunbook: text('backup_runbook').notNull().default(''),
  backupVerifiedAt: timestamp('backup_verified_at', { withTimezone: true }),
  restoreVerifiedAt: timestamp('restore_verified_at', { withTimezone: true }),
  provisionedAt: timestamp('provisioned_at', { withTimezone: true }),
  lastProvisioningAttemptAt: timestamp('last_provisioning_attempt_at', { withTimezone: true }),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabasesProjectNameUnique: uniqueIndex('project_databases_project_name_unique')
    .on(table.projectId, table.name),
  projectDatabasesDatabaseNameUnique: uniqueIndex('project_databases_database_name_unique')
    .on(table.databaseName),
  projectDatabasesUsernameUnique: uniqueIndex('project_databases_username_unique')
    .on(table.username),
  projectDatabasesProjectStatusIdx: index('project_databases_project_status_idx')
    .on(table.projectId, table.status)
}));

export const projectDatabaseServiceLinks = pgTable('project_database_service_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectDatabaseId: uuid('project_database_id').notNull().references(() => projectDatabases.id, { onDelete: 'cascade' }),
  serviceName: varchar('service_name', { length: 32 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabaseServiceLinksDatabaseServiceUnique: uniqueIndex('project_database_service_links_database_service_unique')
    .on(table.projectDatabaseId, table.serviceName),
  projectDatabaseServiceLinksServiceIdx: index('project_database_service_links_service_idx')
    .on(table.serviceName)
}));

export const projectDatabaseEvents = pgTable('project_database_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  databaseId: uuid('database_id').notNull().references(() => projectDatabases.id, { onDelete: 'cascade' }),
  kind: projectDatabaseEventKind('kind').notNull(),
  previousStatus: varchar('previous_status', { length: 48 }),
  nextStatus: varchar('next_status', { length: 48 }).notNull(),
  detail: text('detail').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabaseEventsDatabaseCreatedIdx: index('project_database_events_database_created_idx')
    .on(table.databaseId, table.createdAt),
  projectDatabaseEventsProjectCreatedIdx: index('project_database_events_project_created_idx')
    .on(table.projectId, table.createdAt)
}));

export const projectDatabaseOperations = pgTable('project_database_operations', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  databaseId: uuid('database_id').notNull().references(() => projectDatabases.id, { onDelete: 'cascade' }),
  kind: projectDatabaseOperationKind('kind').notNull(),
  status: projectDatabaseOperationStatus('status').notNull(),
  summary: text('summary').notNull(),
  detail: text('detail').notNull().default(''),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabaseOperationsDatabaseRecordedIdx: index('project_database_operations_database_recorded_idx')
    .on(table.databaseId, table.recordedAt),
  projectDatabaseOperationsProjectRecordedIdx: index('project_database_operations_project_recorded_idx')
    .on(table.projectId, table.recordedAt)
}));

export const projectDatabaseBackupArtifacts = pgTable('project_database_backup_artifacts', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  databaseId: uuid('database_id').notNull().references(() => projectDatabases.id, { onDelete: 'cascade' }),
  label: varchar('label', { length: 160 }).notNull(),
  storageProvider: projectDatabaseBackupArtifactStorageProvider('storage_provider').notNull().default('other'),
  location: text('location').notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }),
  producedAt: timestamp('produced_at', { withTimezone: true }).notNull(),
  retentionExpiresAt: timestamp('retention_expires_at', { withTimezone: true }),
  integrityStatus: projectDatabaseBackupArtifactIntegrityStatus('integrity_status').notNull().default('unknown'),
  lifecycleStatus: projectDatabaseBackupArtifactLifecycleStatus('lifecycle_status').notNull().default('active'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  lifecycleChangedAt: timestamp('lifecycle_changed_at', { withTimezone: true }).defaultNow().notNull(),
  detail: text('detail').notNull().default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabaseBackupArtifactsDatabaseProducedIdx: index('project_database_backup_artifacts_database_produced_idx')
    .on(table.databaseId, table.producedAt),
  projectDatabaseBackupArtifactsProjectCreatedIdx: index('project_database_backup_artifacts_project_created_idx')
    .on(table.projectId, table.createdAt)
}));

export const projectDatabaseRestoreRequests = pgTable('project_database_restore_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  projectId: uuid('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  databaseId: uuid('database_id').notNull().references(() => projectDatabases.id, { onDelete: 'cascade' }),
  backupArtifactId: uuid('backup_artifact_id').references(() => projectDatabaseBackupArtifacts.id, { onDelete: 'set null' }),
  status: projectDatabaseRestoreRequestStatus('status').notNull().default('requested'),
  approvalStatus: projectDatabaseRestoreRequestApprovalStatus('approval_status').notNull().default('pending'),
  approvalDetail: text('approval_detail').notNull().default(''),
  approvalReviewedAt: timestamp('approval_reviewed_at', { withTimezone: true }),
  target: varchar('target', { length: 160 }).notNull(),
  summary: text('summary').notNull(),
  detail: text('detail').notNull().default(''),
  requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull()
}, (table) => ({
  projectDatabaseRestoreRequestsDatabaseRequestedIdx: index('project_database_restore_requests_database_requested_idx')
    .on(table.databaseId, table.requestedAt),
  projectDatabaseRestoreRequestsProjectCreatedIdx: index('project_database_restore_requests_project_created_idx')
    .on(table.projectId, table.createdAt),
  projectDatabaseRestoreRequestsBackupArtifactIdx: index('project_database_restore_requests_backup_artifact_idx')
    .on(table.backupArtifactId)
}));

/** The last messages of a version that was replaced. Docker forgets them together with the container. */
export const savedLogs = pgTable('saved_logs', {
  deploymentId: uuid('deployment_id').primaryKey().references(() => deployments.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  savedAt: timestamp('saved_at', { withTimezone: true }).defaultNow().notNull()
});
