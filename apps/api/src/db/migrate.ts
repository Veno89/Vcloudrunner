import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

import { env } from '../config/env.js';

// Any fixed number works: it only has to be the same for every API process.
const MIGRATION_LOCK_ID = 7_032_026;
const CONNECT_ATTEMPTS = 30;
const CONNECT_RETRY_MS = 1_000;

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

async function connect() {
  for (let attempt = 1; ; attempt += 1) {
    // Migrations may take longer than the request timeout, so the pool settings are not used here.
    const client = new pg.Client({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 5_000 });

    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (attempt >= CONNECT_ATTEMPTS) {
        throw error;
      }
      await new Promise((done) => setTimeout(done, CONNECT_RETRY_MS));
    }
  }
}

/**
 * Applies pending migrations before the API starts. Safe to run repeatedly and from several
 * processes: applied migrations are recorded, and an advisory lock serialises concurrent starts.
 */
export async function runMigrations(): Promise<void> {
  if (!env.AUTO_MIGRATE) {
    return;
  }

  if (!existsSync(migrationsFolder)) {
    throw new Error(`Database migrations are missing at ${migrationsFolder}`);
  }

  const client = await connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end().catch(() => undefined);
  }
}
