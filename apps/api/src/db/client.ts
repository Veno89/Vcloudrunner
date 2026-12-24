import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { env } from '../config/env.js';
import * as schema from './schema.js';

export function createDbClient() {
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_POOL_CONNECTION_TIMEOUT_MS,
    statement_timeout: env.DB_POOL_STATEMENT_TIMEOUT_MS
  });

  // The database restarts now and then. The pool opens new connections by itself, but without a
  // listener the lost ones would end the whole program.
  pool.on('error', (error: Error) => console.warn(JSON.stringify({ level: 40, timestamp: new Date().toISOString(), service: 'api', message: 'lost a database connection', error: error.message })));

  return drizzle(pool, { schema });
}

export type DbClient = ReturnType<typeof createDbClient>;
