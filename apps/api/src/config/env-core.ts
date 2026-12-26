import { z } from 'zod';

const TRUE_ENV_VALUES = new Set(['1', 'true', 'yes', 'on']);
const FALSE_ENV_VALUES = new Set(['0', 'false', 'no', 'off', '']);

function envBoolean(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined) {
      return defaultValue;
    }

    if (typeof value === 'boolean') {
      return value;
    }

    if (typeof value === 'number') {
      if (value === 1) {
        return true;
      }

      if (value === 0) {
        return false;
      }

      return value;
    }

    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();

      if (TRUE_ENV_VALUES.has(normalized)) {
        return true;
      }

      if (FALSE_ENV_VALUES.has(normalized)) {
        return false;
      }
    }

    return value;
  }, z.boolean());
}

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

export const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: envInteger(z.number().int().min(0).max(65535), 4000),
  HOST: z.string().default('0.0.0.0'),
  TRUST_PROXY: envBoolean(false),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  AUTO_MIGRATE: envBoolean(false),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 characters'),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:3000,http://127.0.0.1:3000'),
  CORS_ALLOW_CREDENTIALS: envBoolean(false),
  API_RATE_LIMIT_MAX: envInteger(z.number().int().min(1), 120),
  API_RATE_LIMIT_WINDOW_MS: envInteger(z.number().int().min(1000), 60000),
  API_RATE_LIMIT_ALLOWLIST: z.string().default('127.0.0.1,::1'),
  PLATFORM_DOMAIN: z.string().default('localhost'),
  APPS_INTERNAL_URL: z.string().url().default('http://caddy:8082'),
  APPS_PUBLIC_PORT: envInteger(z.number().int().min(1).max(65535), 80),
  APPS_PUBLIC_HTTPS_PORT: envInteger(z.number().int().min(1).max(65535), 443),
  /** Where database programs on this computer connect, while that is switched on. */
  APPS_DATABASE_PORT: envInteger(z.number().int().min(1).max(65535), 5433),
  /** The same ports as other devices see them, for example 8200-8229. */
  APPS_NETWORK_PORTS: z.string().regex(/^\d{2,5}-\d{2,5}$/).default('8100-8129'),
  APP_NETWORK_PORT_START: envInteger(z.number().int().min(1).max(65535), 8100),
  APP_NETWORK_PORT_END: envInteger(z.number().int().min(1).max(65535), 8129),
  WORKER_INTERNAL_URL: z.string().url().default('http://localhost:4100'),
  HOST_AGENT_TOKEN: z.string().default(''),
  SNAPSHOT_DIR: z.string().default('.tmp/snapshots'),
  BACKUP_DIR: z.string().default('.tmp/backups'),
  ALLOW_REGISTRATION: envBoolean(false),
  /** Asks GitHub once a day for a newer version of Vcloudrunner. */
  UPDATE_CHECK: envBoolean(true),
  MANAGED_POSTGRES_ADMIN_URL: z.string().default(''),
  MANAGED_POSTGRES_RUNTIME_HOST: z.string().default(''),
  MANAGED_POSTGRES_RUNTIME_PORT: envInteger(z.number().int().min(1).max(65535), 5432),
  MANAGED_POSTGRES_RUNTIME_SSL_MODE: z.enum(['disable', 'prefer', 'require']).default('disable'),
  DEPLOYMENT_DEFAULT_CONTAINER_PORT: envInteger(z.number().int().min(1).max(65535), 3000),
  DEPLOYMENT_DEFAULT_MEMORY_MB: envInteger(z.number().int().min(64), 512),
  DEPLOYMENT_DEFAULT_CPU_MILLICORES: envInteger(z.number().int().min(100), 1000),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DB_POOL_MAX: envInteger(z.number().int().min(1), 20),
  DB_POOL_IDLE_TIMEOUT_MS: envInteger(z.number().int().min(1000), 30000),
  DB_POOL_CONNECTION_TIMEOUT_MS: envInteger(z.number().int().min(1000), 5000),
  DB_POOL_STATEMENT_TIMEOUT_MS: envInteger(z.number().int().min(0), 30000),
  GITHUB_APP_ID: z.string().default(''),
  GITHUB_APP_PRIVATE_KEY: z.string().default(''),
  GITHUB_APP_SLUG: z.string().default('vcloudrunner'),
  GITHUB_CLIENT_ID: z.string().default(''),
  GITHUB_CLIENT_SECRET: z.string().default(''),
  GITHUB_WEBHOOK_SECRET: z.string().default('')
});

export type AppEnv = z.infer<typeof EnvSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): AppEnv {
  return EnvSchema.parse(source);
}

