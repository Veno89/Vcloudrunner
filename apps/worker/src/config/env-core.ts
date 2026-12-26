import { z } from 'zod';

function envInteger<T extends z.ZodNumber>(schema: T, defaultValue?: number) {
  return z.preprocess((value) => {
    if (value === undefined) {
      return defaultValue !== undefined ? defaultValue : value;
    }

    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : value;
    }

    if (typeof value === 'string') {
      const normalized = value.trim();

      if (normalized.length === 0) {
        return defaultValue !== undefined ? defaultValue : value;
      }

      if (/^-?\d+$/.test(normalized)) {
        return Number(normalized);
      }
    }

    return value;
  }, schema);
}

export const WorkerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DOCKER_SOCKET_PATH: z.string().default('/var/run/docker.sock'),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 characters'),
  INTERNAL_API_HOST: z.string().default('0.0.0.0'),
  INTERNAL_API_PORT: envInteger(z.number().int().min(0).max(65535), 4100),
  PLATFORM_COMPOSE_PROJECT: z.string().min(1).default('vcloudrunner'),
  TLS_DIR: z.string().default('.tmp/tls'),
  SNAPSHOT_DIR: z.string().default('.tmp/snapshots'),
  BACKUP_DIR: z.string().default('.tmp/backups'),
  DOCKER_DATA_PROBE_PATH: z.string().default(''),
  WORK_DIR: z.string().default('.tmp/deployments'),
  PLATFORM_DOMAIN: z.string().default('localhost'),
  APPS_PUBLIC_PORT: envInteger(z.number().int().min(1).max(65535), 80),
  APPS_PUBLIC_HTTPS_PORT: envInteger(z.number().int().min(1).max(65535), 443),
  CADDY_ADMIN_SOCKET: z.string().default('/run/caddy-admin/admin.sock'),
  DASHBOARD_UPSTREAM: z.string().default('dashboard:3001'),
  API_UPSTREAM: z.string().default('api:4000'),
  DEPLOYMENT_CONCURRENCY: envInteger(z.number().int().min(1).max(8), 1),
  DEPLOYMENT_READY_TIMEOUT_MS: envInteger(z.number().int().min(5000), 120000),
  DEPLOYMENT_VERSIONS_TO_KEEP: envInteger(z.number().int().min(1).max(20), 3),
  RECONCILE_INTERVAL_MS: envInteger(z.number().int().min(5000), 30000),
  DEPLOYMENT_DEFAULT_CONTAINER_PORT: envInteger(z.number().int().min(1).max(65535), 3000),
  DEPLOYMENT_DEFAULT_MEMORY_MB: envInteger(z.number().int().min(64), 512),
  DEPLOYMENT_DEFAULT_CPU_MILLICORES: envInteger(z.number().int().min(100), 1000),
  DEPLOYMENT_EXECUTION_TIMEOUT_MS: envInteger(z.number().int().min(60000), 1200000),
  DEPLOYMENT_STUCK_RECOVERY_INTERVAL_MS: envInteger(z.number().int().min(60000), 300000),
  DEPLOYMENT_STUCK_QUEUED_MAX_AGE_MINUTES: envInteger(z.number().int().min(1), 30),
  DEPLOYMENT_STUCK_BUILDING_MAX_AGE_MINUTES: envInteger(z.number().int().min(1), 60),
  DEPLOYMENT_LOG_RETENTION_DAYS: envInteger(z.number().int().min(1), 14),
  DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT: envInteger(z.number().int().min(100), 2000),
  DEPLOYMENT_LOG_PRUNE_INTERVAL_MS: envInteger(z.number().int().min(60000), 300000),
  DB_POOL_MAX: envInteger(z.number().int().min(1), 10),
  DB_POOL_IDLE_TIMEOUT_MS: envInteger(z.number().int().min(1000), 30000),
  DB_POOL_CONNECTION_TIMEOUT_MS: envInteger(z.number().int().min(1000), 5000),
  DB_POOL_STATEMENT_TIMEOUT_MS: envInteger(z.number().int().min(0), 30000),
  GITHUB_TOKEN: z.string().default('')
});

export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): WorkerEnv {
  return WorkerEnvSchema.parse(source);
}
