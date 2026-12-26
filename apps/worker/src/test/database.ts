import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

import type { Queryable } from '../services/deployment-state.repository.js';

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../../../api/drizzle');

/** A real PostgreSQL inside this process, with every migration of the API applied. */
export async function createTestDatabase() {
  const server = new PGlite({ extensions: { pgcrypto } });
  await server.transaction(async (transaction) => {
    for (const name of readdirSync(migrationsFolder).filter((file) => file.endsWith('.sql')).sort()) {
      await transaction.exec(readFileSync(join(migrationsFolder, name), 'utf8'));
    }
  });
  const query = async (text: string, params?: unknown[]) => server.query<Record<string, unknown>>(text, params);
  const insert = async (table: string, values: Record<string, unknown>) => {
    const names = Object.keys(values);
    const { rows } = await query(`insert into ${table} (${names.join(', ')}) values (${names.map((_name, index) => `$${index + 1}`).join(', ')}) returning id`, Object.values(values));
    return String(rows[0]!.id);
  };

  return { pool: { query } satisfies Queryable, query, insert, close: () => server.close() };
}
