import { defineConfig } from 'drizzle-kit';
import { loadEnvFiles } from './src/config/env-loader.ts';
import { requireDrizzleDatabaseUrl } from './src/config/drizzle-env.ts';

loadEnvFiles();

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  // Writing a migration only compares files.
  ...(process.argv.includes('generate') ? {} : { dbCredentials: { url: requireDrizzleDatabaseUrl(process.env) } })
});
