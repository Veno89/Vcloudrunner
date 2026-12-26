import {
  createManagedPostgresEnvKeys
} from '@vcloudrunner/shared-types';

import {
  buildManagedPostgresConnectionString
} from '../../services/managed-postgres-provisioner.service.js';
import type { ProjectDatabaseHealthStatus, ProjectDatabaseRecord } from './project-databases.repository.js';

export type ProjectDatabaseHealthSnapshot = Pick<
  ProjectDatabaseRecord,
  | 'healthStatus' | 'healthStatusDetail' | 'healthStatusChangedAt' | 'lastHealthCheckAt'
  | 'lastHealthyAt' | 'lastHealthErrorAt' | 'consecutiveHealthCheckFailures'
>;

export type { ProjectDatabaseHealthStatus };

/** What the API returns: the stored record with its password and address. */
export interface ProjectDatabaseViewRecord extends Omit<ProjectDatabaseRecord, 'encryptedPassword' | 'verifyTls'> {
  verifyTls: boolean;
  password: string;
  connectionString: string | null;
  generatedEnvironment: ReturnType<typeof createManagedPostgresEnvKeys>;
}

export function normalizeManagedDatabaseName(name: string) {
  return name.trim().toLowerCase();
}

export function sanitizeIdentifierSegment(value: string) {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  return normalized.length > 0 ? normalized : 'db';
}

export function createManagedIdentifier(input: {
  prefix: 'db' | 'user';
  projectSlug: string;
  databaseName: string;
  suffix: string;
}) {
  const projectSlug = sanitizeIdentifierSegment(input.projectSlug);
  const databaseName = sanitizeIdentifierSegment(input.databaseName);
  const suffix = sanitizeIdentifierSegment(input.suffix);
  const maxBaseLength = 63 - input.prefix.length - suffix.length - 2;
  const base = `${projectSlug}_${databaseName}`.slice(0, Math.max(8, maxBaseLength)).replace(/_+$/g, '');

  return `${input.prefix}_${base}_${suffix}`.slice(0, 63);
}

export function createUnknownHealthSnapshot(
  record: ProjectDatabaseRecord,
  detail: string
): ProjectDatabaseHealthSnapshot {
  const changedAt = record.healthStatus === 'unknown'
    ? record.healthStatusChangedAt
    : new Date();

  return {
    healthStatus: 'unknown',
    healthStatusDetail: detail,
    healthStatusChangedAt: changedAt,
    lastHealthCheckAt: record.lastHealthCheckAt,
    lastHealthyAt: record.lastHealthyAt,
    lastHealthErrorAt: record.lastHealthErrorAt,
    consecutiveHealthCheckFailures: 0
  };
}

export function toViewRecord(
  record: ProjectDatabaseRecord,
  decryptPassword: (encrypted: string) => string
): ProjectDatabaseViewRecord {
  const { encryptedPassword, ...stored } = record;
  const password = decryptPassword(encryptedPassword);
  const generatedEnvironment = createManagedPostgresEnvKeys(record.name);
  const connectionString =
    record.connectionHost && record.connectionPort && record.connectionSslMode
      ? buildManagedPostgresConnectionString({
          host: record.connectionHost,
          port: record.connectionPort,
          databaseName: record.databaseName,
          username: record.username,
          password,
          sslMode: record.connectionSslMode
        })
      : null;

  return {
    ...stored,
    verifyTls: record.verifyTls ?? false,
    password,
    connectionString,
    generatedEnvironment
  };
}
