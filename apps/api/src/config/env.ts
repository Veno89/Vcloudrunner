import { parseEnv, type AppEnv } from './env-core.js';
import { loadEnvFiles } from './env-loader.js';

loadEnvFiles();

export const env: AppEnv = parseEnv(process.env);
export type { AppEnv };
