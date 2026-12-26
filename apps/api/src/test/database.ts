import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/pglite';

import type { DbClient } from '../db/client.js';
import * as schema from '../db/schema.js';

const migrationsFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/** A real PostgreSQL inside this process, with every migration applied. Close it at the end of the test file. */
export async function createTestDatabase() {
  const server = new PGlite({ extensions: { pgcrypto } });
  const db = drizzle(server, { schema });
  // All in one transaction, as when the API starts. The migrator for this database cannot be used: it
  // refuses files with several commands.
  await server.transaction(async (transaction) => {
    for (const statement of readMigrationFiles({ migrationsFolder }).flatMap((migration) => migration.sql)) {
      await transaction.exec(statement);
    }
  });

  return {
    server,
    db: db as unknown as DbClient,
    close: () => server.close(),

    async addUser(email = 'owner@example.com') {
      const [user] = await db.insert(schema.users).values({ email, name: 'Owner' }).returning();
      return user!;
    },

    async addProject(userId: string, slug = 'shop') {
      const [project] = await db.insert(schema.projects).values({ userId, name: slug, slug, gitRepositoryUrl: 'https://example.com/shop.git' }).returning();
      return project!;
    }
  };
}
