// Node ESM resolution needs the extension; bundlers accept it as well.
export * from './hosting.js';
export * from './backup.js';
export * from './secrets.js';
import type { DeploymentSource, ServiceBuildConfig, ServiceVolume } from './hosting.js';

export type DeploymentStatus = 'queued' | 'building' | 'running' | 'failed' | 'stopped' | 'superseded';

export type ProjectServiceKind = 'web' | 'worker';

export type ProjectServiceExposure = 'public' | 'internal';

export interface HealthCheckConfig {
  command: string;
  intervalSeconds: number;
  timeoutSeconds: number;
  retries: number;
  startPeriodSeconds: number;
}

export type RestartPolicyName = 'no' | 'always' | 'unless-stopped' | 'on-failure';

export interface ProjectServiceRuntimeOverrides {
  containerPort?: number;
  memoryMb?: number;
  cpuMillicores?: number;
  healthCheck?: HealthCheckConfig;
  restartPolicy?: RestartPolicyName;
}

export interface ProjectServiceDefinition {
  name: string;
  kind: ProjectServiceKind;
  sourceRoot: string;
  exposure: ProjectServiceExposure;
  runtime?: ProjectServiceRuntimeOverrides;
  build?: ServiceBuildConfig;
  volumes?: ServiceVolume[];
  /** Runs a finished image next to the project, for example Redis, instead of building anything. */
  image?: string;
}

export const REDIS_SERVICE_NAME = 'redis';
export const REDIS_PORT = 6379;

/**
 * A Redis server that belongs to one project. It has no password, because only the services of
 * the same project can reach it, and it keeps its data between updates.
 */
export function createRedisService(): ProjectServiceDefinition {
  return {
    name: REDIS_SERVICE_NAME,
    kind: 'worker',
    sourceRoot: '.',
    exposure: 'internal',
    image: 'redis:7-alpine',
    runtime: {
      containerPort: REDIS_PORT,
      memoryMb: 256,
      cpuMillicores: 500,
      healthCheck: { command: 'redis-cli ping | grep -q PONG', intervalSeconds: 60, timeoutSeconds: 3, retries: 3, startPeriodSeconds: 30 }
    },
    volumes: [{ name: 'data', mountPath: '/data' }]
  };
}

/** At most a minute of changes is lost in a power cut. Without this it can be an hour. */
export const REDIS_COMMAND = ['redis-server', '--save', '60', '1'];

/** The server that the platform adds to a project, and not one that a project brings itself. */
export function isOwnRedis(service: { name: string; image?: string; volumes?: readonly ServiceVolume[] }) {
  return service.name === REDIS_SERVICE_NAME && /^redis:/.test(service.image ?? '') && (service.volumes ?? []).some((volume) => volume.mountPath === '/data');
}

export interface ProjectServiceTarget {
  kind?: ProjectServiceKind;
  exposure?: ProjectServiceExposure;
}

export const DEFAULT_PROJECT_SERVICE_NAME = 'app';

function hashServiceIdentity(value: string): string {
  let hash = 2166136261;

  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function createDefaultProjectServices(): ProjectServiceDefinition[] {
  return [
    {
      name: DEFAULT_PROJECT_SERVICE_NAME,
      kind: 'web',
      sourceRoot: '.',
      exposure: 'public'
    }
  ];
}

export function normalizeProjectServices(
  services?: readonly ProjectServiceDefinition[] | null
): ProjectServiceDefinition[] {
  const source = services && services.length > 0 ? services : createDefaultProjectServices();

  return source.map((service) => ({
    ...service,
    ...(service.runtime ? { runtime: { ...service.runtime } } : {})
  }));
}

export function getPrimaryProjectService(
  services?: readonly ProjectServiceDefinition[] | null
): ProjectServiceDefinition {
  const normalizedServices = normalizeProjectServices(services);

  return normalizedServices.find((service) => service.exposure === 'public')
    ?? normalizedServices[0]!;
}

export function getProjectServiceByName(
  services: readonly ProjectServiceDefinition[] | null | undefined,
  serviceName: string
): ProjectServiceDefinition | null {
  const normalizedServices = normalizeProjectServices(services);

  return normalizedServices.find((service) => service.name === serviceName) ?? null;
}

export function resolveProjectService(
  services?: readonly ProjectServiceDefinition[] | null,
  serviceName?: string | null
): ProjectServiceDefinition | null {
  if (serviceName && serviceName.length > 0) {
    return getProjectServiceByName(services, serviceName);
  }

  return getPrimaryProjectService(services);
}

export function isPublicWebServiceTarget(service?: ProjectServiceTarget | null): boolean {
  return (service?.kind ?? 'web') === 'web' && (service?.exposure ?? 'public') === 'public';
}

export function toProjectServiceEnvToken(serviceName: string): string {
  return serviceName.replace(/-/g, '_').toUpperCase();
}

export function toManagedResourceEnvToken(resourceName: string): string {
  const normalized = resourceName
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .toUpperCase();

  return normalized.length > 0 ? normalized : 'DATABASE';
}

export interface ManagedPostgresEnvKeys {
  prefix: string;
  databaseUrlKey: string;
  hostKey: string;
  portKey: string;
  databaseNameKey: string;
  usernameKey: string;
  passwordKey: string;
}

export function createManagedPostgresEnvKeys(resourceName: string): ManagedPostgresEnvKeys {
  const prefix = toManagedResourceEnvToken(resourceName);

  return {
    prefix,
    databaseUrlKey: `${prefix}_DATABASE_URL`,
    hostKey: `${prefix}_DATABASE_HOST`,
    portKey: `${prefix}_DATABASE_PORT`,
    databaseNameKey: `${prefix}_DATABASE_NAME`,
    usernameKey: `${prefix}_DATABASE_USER`,
    passwordKey: `${prefix}_DATABASE_PASSWORD`
  };
}

export function buildProjectServiceInternalHostname(
  projectSlug: string,
  serviceName: string
): string {
  const base = `svc-${projectSlug}-${serviceName}`;
  if (base.length <= 63) {
    return base;
  }

  const hash = hashServiceIdentity(`${projectSlug}:${serviceName}`);
  const truncatedProjectSlug = projectSlug.slice(0, 24).replace(/-+$/g, '') || 'project';
  const truncatedServiceName = serviceName.slice(0, 24).replace(/-+$/g, '') || 'service';

  return `svc-${truncatedProjectSlug}-${truncatedServiceName}-${hash}`;
}

export interface ProjectDto {
  id: string;
  userId: string;
  name: string;
  slug: string;
  gitRepositoryUrl: string | null;
  defaultBranch: string;
  services: ProjectServiceDefinition[];
  createdAt: string;
  updatedAt: string;
}

export const QUEUE_NAMES = {
  deployment: 'deployment-jobs'
} as const;

export interface DeploymentRuntimeConfig {
  containerPort: number;
  memoryMb: number;
  cpuMillicores: number;
  healthCheck?: HealthCheckConfig;
  restartPolicy?: RestartPolicyName;
}

export interface DeploymentJobPayload {
  deploymentId: string;
  projectId: string;
  projectSlug: string;
  projectName?: string;
  correlationId?: string;
  source: DeploymentSource;
  serviceName?: string;
  serviceKind?: ProjectServiceKind;
  serviceSourceRoot?: string;
  serviceExposure?: ProjectServiceExposure;
  publicRouteHosts?: string[];
  build?: ServiceBuildConfig;
  volumes?: ServiceVolume[];
  /** Instead of what the image would start by itself. */
  command?: string[];
  /** Ignore the layer cache for this build. */
  noCache?: boolean;
  /** Encrypted DeploymentJobSecrets. Decrypted values never enter the queue. */
  sealedSecrets: string;
  runtime: DeploymentRuntimeConfig;
}

export interface DeploymentJobSecrets {
  env: Record<string, string>;
  gitAccessToken?: string;
}

export function formatCertificateFingerprintPreview(
  fingerprintSha256: string | null | undefined
): string | null {
  if (!fingerprintSha256) {
    return null;
  }
  if (fingerprintSha256.length <= 20) {
    return fingerprintSha256;
  }
  return `${fingerprintSha256.slice(0, 16)}...${fingerprintSha256.slice(-12)}`;
}
