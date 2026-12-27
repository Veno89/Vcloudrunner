# Database schema

The source is `apps/api/src/db/schema.ts` (Drizzle, PostgreSQL 16). This page explains it.

**Not used any more:** `project_members`, `project_invitations`, `project_domain_events`, `project_database_events`,
`project_database_operations`, `project_database_backup_artifacts`, `project_database_restore_requests`, the backup
columns of `project_databases`, and all columns of `domains` about verification, ownership, TLS and certificates. They
belong to functions that were removed in December 2026. The tables are still there, because deleting them cannot be
undone. Nothing reads or writes them.

---

## Enums

| Enum | Values |
|------|--------|
| `deployment_status` | `queued`, `building`, `running`, `failed`, `stopped`, `superseded` |
| `project_member_role` | `viewer`, `editor`, `admin` |
| `project_invitation_status` | `pending`, `accepted`, `cancelled` |
| `project_database_engine` | `postgres` |
| `project_database_status` | `pending_config`, `provisioning`, `ready`, `failed` |
| `project_database_health_status` | `unknown`, `healthy`, `unreachable`, `credentials_invalid`, `failing` |
| `project_database_backup_mode` | `none`, `external` |
| `project_database_backup_schedule` | `daily`, `weekly`, `monthly`, `custom` |
| `project_database_event_kind` | `provisioning`, `runtime_health`, `credentials`, `backup_policy`, `recovery_check`, `backup_operation`, `restore_operation`, `backup_artifact`, `restore_request` |
| `project_database_operation_kind` | `backup`, `restore` |
| `project_database_operation_status` | `succeeded`, `failed` |
| `project_database_backup_artifact_storage_provider` | `s3`, `gcs`, `azure`, `local`, `other` |
| `project_database_backup_artifact_integrity_status` | `unknown`, `verified`, `failed` |
| `project_database_backup_artifact_lifecycle_status` | `active`, `archived`, `purged` |
| `project_database_restore_request_status` | `requested`, `in_progress`, `succeeded`, `failed`, `cancelled` |
| `project_database_restore_request_approval_status` | `pending`, `approved`, `rejected` |
| `project_domain_ownership_status` | `managed`, `verified`, `pending`, `mismatch`, `unknown` |
| `project_domain_verification_status` | `managed`, `verified`, `pending`, `mismatch`, `unknown` |
| `project_domain_tls_status` | `ready`, `pending`, `invalid`, `unknown` |
| `project_domain_event_kind` | `ownership`, `tls`, `certificate`, `certificate_trust`, `certificate_path_validity`, `certificate_identity`, `certificate_attention`, `certificate_chain` |

---

## Tables

### `users`

Account identity. Supports email+password authentication (optional `password_hash`).

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK, random default |
| `email` | varchar(320) | NOT NULL, unique index |
| `name` | varchar(128) | NOT NULL |
| `password_hash` | text | nullable |
| `created_at` | timestamptz | NOT NULL, default now |
| `updated_at` | timestamptz | NOT NULL, default now |

### `api_tokens`

Bearer tokens for API access. Supports SHA-256 hash-based lookup, scopes (JSONB array), revocation, and expiry. Also used for dashboard session tokens.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `user_id` | uuid | NOT NULL, FK → users |
| `token` | text | nullable, unique (legacy plain-text; new tokens are hashed) |
| `token_hash` | text | NOT NULL, unique |
| `token_last4` | varchar(4) | NOT NULL |
| `role` | varchar(16) | NOT NULL, default `'user'` |
| `scopes` | jsonb (string[]) | NOT NULL, default `[]` |
| `label` | varchar(128) | nullable |
| `expires_at` | timestamptz | nullable |
| `revoked_at` | timestamptz | nullable |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

Indexes: `user_id`

### `projects`

Projects from a folder, Git or an image. A project belongs to one account and can have several services (JSONB column `services`).

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `user_id` | uuid | NOT NULL, FK → users |
| `name` | varchar(64) | NOT NULL |
| `slug` | varchar(64) | NOT NULL, unique |
| `source_type` | varchar(16) | NOT NULL, `folder`, `git` or `image` |
| `source_folder_id` / `source_folder_path` | varchar(64) / text | nullable |
| `source_image` | text | nullable |
| `git_repository_url` | text | nullable |
| `default_branch` | varchar(255) | NOT NULL, default `'main'` |
| `services` | jsonb (ProjectServiceDefinition[]) | NOT NULL, default single `web` service |
| `visibility` | varchar(16) | NOT NULL, `local`, `network` or `public` |
| `network_port` | integer | nullable, unique |
| `local_https` | boolean | NOT NULL, default false |
| `access_password_hash` | text | nullable, bcrypt. Password for visitors from other devices |
| `reaches_home` | boolean | NOT NULL, default false. The application may use devices in the home network |
| `auto_deploy`, `auto_deploy_commit`, `auto_deploy_error`, `auto_deploy_checked_at` | | Updates from Git by itself |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

Indexes: `user_id`

### `saved_logs`

The last messages of a version that was replaced, up to 2,000 lines. The three newest ones of each service are kept.

| Column | Type | Constraints |
|--------|------|-------------|
| `deployment_id` | uuid | PK, FK → deployments, cascade |
| `content` | text | NOT NULL, one message per line, with the time in front |
| `saved_at` | timestamptz | NOT NULL |

### `deployments`

Immutable deployment attempts. Each deployment targets a specific service within a project.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `project_id` | uuid | NOT NULL, FK → projects |
| `service_name` | varchar(32) | NOT NULL, default `'web'` |
| `status` | deployment_status | NOT NULL, default `'queued'` |
| `commit_sha` | varchar(64) | nullable |
| `branch` | varchar(255) | nullable |
| `build_logs_url` | text | nullable |
| `runtime_url` | text | nullable |
| `metadata` | jsonb | NOT NULL, default `{}` |
| `created_at` / `updated_at` | timestamptz | NOT NULL |
| `started_at` / `finished_at` | timestamptz | nullable |

Indexes: `project_id`, composite `(project_id, service_name)`, `status`

### `environment_variables`

Encrypted key/value configuration per project.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `project_id` | uuid | NOT NULL, FK → projects |
| `key` | varchar(255) | NOT NULL |
| `encrypted_value` | text | NOT NULL |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

Indexes: `project_id`, unique `(project_id, key)`

### `containers`

Runtime mapping between a deployment and its Docker container.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `deployment_id` | uuid | NOT NULL, FK → deployments, unique |
| `container_id` | varchar(128) | NOT NULL, unique |
| `image` | varchar(255) | NOT NULL |
| `internal_port` | integer | NOT NULL |
| `host_port` | integer | NOT NULL |
| `is_healthy` | boolean | NOT NULL, default false |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

### `deployment_logs`

Queryable log entries per deployment.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `deployment_id` | uuid | NOT NULL, FK → deployments |
| `level` | varchar(16) | NOT NULL, default `'info'` |
| `message` | text | NOT NULL |
| `timestamp` | timestamptz | NOT NULL, default now |

Indexes: `deployment_id`

### `domains`

Addresses of projects: the automatic one and own domains. Only the columns before **Verification** are used.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `project_id` | uuid | NOT NULL, FK → projects |
| `deployment_id` | uuid | nullable, FK → deployments |
| `host` | varchar(255) | NOT NULL, unique |
| `target_port` | integer | NOT NULL |
| **Verification** | | |
| `verification_token` | varchar(96) | nullable |
| `verification_status` | project_domain_verification_status | nullable |
| `verification_detail` | text | nullable |
| `verification_checked_at` / `verification_status_changed_at` / `verification_verified_at` | timestamptz | nullable |
| **Ownership & TLS** | | |
| `ownership_status` | project_domain_ownership_status | nullable |
| `ownership_detail` | text | nullable |
| `tls_status` | project_domain_tls_status | nullable |
| `tls_detail` | text | nullable |
| **Certificate metadata** | | |
| `certificate_valid_from` / `certificate_valid_to` | timestamptz | nullable |
| `certificate_subject_name` / `certificate_issuer_name` | text | nullable |
| `certificate_subject_alt_names` | jsonb (string[]) | NOT NULL, default `[]` |
| `certificate_fingerprint_sha256` | varchar(128) | nullable |
| `certificate_serial_number` | varchar(128) | nullable |
| **Certificate chain** | | |
| `certificate_chain_subjects` | jsonb (string[]) | NOT NULL, default `[]` |
| `certificate_chain_entries` | jsonb (ChainEntry[]) | NOT NULL, default `[]` |
| `certificate_root_subject_name` | text | nullable |
| `certificate_last_healthy_chain_entries` | jsonb (ChainEntry[]) | NOT NULL, default `[]` |
| **Certificate lifecycle tracking** | | |
| `certificate_chain_changed_at` / `certificate_chain_observed_count` | timestamptz / integer | |
| `certificate_chain_last_healthy_at` | timestamptz | nullable |
| `certificate_path_validity_changed_at` / `certificate_path_validity_observed_count` | timestamptz / integer | |
| `certificate_path_validity_last_healthy_at` | timestamptz | nullable |
| `certificate_validation_reason` | varchar(64) | nullable |
| `certificate_first_observed_at` / `certificate_changed_at` / `certificate_last_rotated_at` | timestamptz | nullable |
| `certificate_guidance_changed_at` / `certificate_guidance_observed_count` | timestamptz / integer | |
| **Diagnostics & status change tracking** | | |
| `diagnostics_checked_at` / `ownership_status_changed_at` / `tls_status_changed_at` | timestamptz | nullable |
| `ownership_verified_at` / `tls_ready_at` | timestamptz | nullable |
| `created_at` / `updated_at` | timestamptz | NOT NULL |


### `project_databases`

Managed database instances per project (currently Postgres only). Tracks provisioning, health, credentials, and backup configuration.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `project_id` | uuid | NOT NULL, FK → projects (cascade) |
| `engine` | project_database_engine | NOT NULL, default `'postgres'` |
| `name` | varchar(48) | NOT NULL |
| `status` | project_database_status | NOT NULL, default `'pending_config'` |
| `status_detail` | text | NOT NULL, default `''` |
| `database_name` | varchar(63) | NOT NULL, unique |
| `username` | varchar(63) | NOT NULL, unique |
| `encrypted_password` | text | NOT NULL |
| `connection_host` / `connection_port` / `connection_ssl_mode` | varchar / integer / varchar | nullable |
| **Health** | | |
| `health_status` | project_database_health_status | NOT NULL, default `'unknown'` |
| `health_status_detail` | text | NOT NULL |
| `health_status_changed_at` / `last_health_check_at` / `last_healthy_at` / `last_health_error_at` | timestamptz | nullable |
| `consecutive_health_check_failures` | integer | NOT NULL, default 0 |
| **Credentials & backup** | | |
| `credentials_rotated_at` | timestamptz | nullable |
| `backup_mode` | project_database_backup_mode | NOT NULL, default `'none'` |
| `backup_schedule` | project_database_backup_schedule | nullable |
| `backup_runbook` | text | NOT NULL, default `''` |
| `backup_verified_at` / `restore_verified_at` | timestamptz | nullable |
| **Provisioning** | | |
| `provisioned_at` / `last_provisioning_attempt_at` / `last_error_at` | timestamptz | nullable |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

Indexes: unique `(project_id, name)`, unique `database_name`, unique `username`, `(project_id, status)`

### `project_database_service_links`

Maps a managed database to the project services that consume it.

| Column | Type | Constraints |
|--------|------|-------------|
| `id` | uuid | PK |
| `project_database_id` | uuid | NOT NULL, FK → project_databases (cascade) |
| `service_name` | varchar(32) | NOT NULL |
| `created_at` / `updated_at` | timestamptz | NOT NULL |

Indexes: unique `(project_database_id, service_name)`, `service_name`


---

## Relationships

- User `1 → N` Projects (owner)
- User `1 → N` ApiTokens
- Project `1 → N` Deployments
- Project `1 → N` EnvironmentVariables
- Project `1 → N` Domains
- Project `1 → N` ProjectDatabases
- Deployment `1 → 1` Container
- Deployment `1 → N` DeploymentLogs
- ProjectDatabase `1 → N` ProjectDatabaseServiceLinks

---

### Tables added for personal hosting (migrations 0033 to 0037)

| Table | Content |
|---|---|
| `source_snapshots` | Copies of project folders: state, size, analysis, sealed values of the `.env` file until the project is created |
| `resource_samples` | Memory and processor per project, every 5 minutes, kept for 14 days |
| `platform_settings` | Settings of the installation by key: `backups`, `backup-copies`, `notifications` |
| `backups` | Backups with contents (without secrets), sealed key and description, result of the check, state of the copy |
| `backup_restores` | Restores and the projects they created |
| `scheduled_requests` | Scheduled tasks: address, time, name of the setting with the secret, last result |

New columns: `projects.source_type`, `source_folder_id`, `source_folder_path`, `source_image`, `visibility`,
`network_port`, `local_https`, `auto_deploy*`; `deployments.stage`, `image_tag`, `source_snapshot_id`,
`error_code`, `error_message` and the status `superseded`; `project_databases.env_key`, `verify_tls`.

---

## Notes

- All primary keys are UUID v4 with random defaults.
- All tables include `created_at` / `updated_at` timestamptz columns.
- Deployment metadata is stored as JSONB for forward compatibility.
- Project `services` uses a JSONB column holding `ProjectServiceDefinition[]` (from `@vcloudrunner/shared-types`).
- API token lookup uses SHA-256 hashed tokens (`token_hash`); the plain `token` column is nullable for backward compatibility.
- Environment variable values are encrypted at rest (`encrypted_value`).
- Managed database passwords are encrypted at rest (`encrypted_password`).
- Cascade deletes are used on project-scoped child tables (members, invitations, databases, domain events).

---

## Migration Workflow

- Migration history lives under `apps/api/drizzle/` as SQL files + Drizzle metadata.
- The API applies them when it starts (`AUTO_MIGRATE=true` in Compose). By hand: `npm --workspace @vcloudrunner/api run db:migrate`
- Never change a migration that was released.
- Generate new migration: update `apps/api/src/db/schema.ts`, then `npm --workspace @vcloudrunner/api run db:generate`
- Commit the generated SQL + meta changes.
- `db:push` is useful for local experiments but is not the canonical reproducible path.
