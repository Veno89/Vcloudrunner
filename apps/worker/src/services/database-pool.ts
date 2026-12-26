import { Pool } from 'pg';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';

/** Connections to the platform's own database. */
export function createDatabasePool(PoolClass: typeof Pool = Pool): Pool {
  const pool = new PoolClass({
    connectionString: env.DATABASE_URL,
    max: env.DB_POOL_MAX,
    idleTimeoutMillis: env.DB_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_POOL_CONNECTION_TIMEOUT_MS,
    statement_timeout: env.DB_POOL_STATEMENT_TIMEOUT_MS
  });
  // The database restarts now and then. The pool opens new connections by itself, but without a
  // listener the lost ones would end the whole program.
  pool.on('error', (error) => logger.warn('lost a database connection', { error: error.message }));

  return pool;
}
