import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

import { createTestDatabase } from '../test/database.js';
import * as schema from './schema.js';

// The entry for ES modules of drizzle-kit cannot be loaded.
const { generateDrizzleJson, generateMigration } = createRequire(import.meta.url)('drizzle-kit/api') as typeof import('drizzle-kit/api');

const metaFolder = resolve(dirname(fileURLToPath(import.meta.url)), '../../drizzle/meta');

async function describeDatabase(server: PGlite) {
  const columns = await server.query<{ entry: string }>(`
    select format('column %s.%s %s%s default %s', c.relname, a.attname, format_type(a.atttypid, a.atttypmod),
      case when a.attnotnull then ' not null' else '' end, coalesce(pg_get_expr(d.adbin, d.adrelid), 'none')) as entry
    from pg_attribute a
    join pg_class c on c.oid = a.attrelid and c.relkind = 'r' and c.relnamespace = 'public'::regnamespace
    left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
    where a.attnum > 0 and not a.attisdropped`);
  const indexes = await server.query<{ entry: string }>(`select indexdef as entry from pg_indexes where schemaname = 'public'`);
  const constraints = await server.query<{ entry: string }>(`
    select format('constraint on %s: %s', conrelid::regclass, pg_get_constraintdef(oid)) as entry
    from pg_constraint where connamespace = 'public'::regnamespace and contype in ('f', 'c')`);
  const enums = await server.query<{ entry: string }>(`
    select format('enum %s: %s', t.typname, string_agg(e.enumlabel, ', ' order by e.enumlabel)) as entry
    from pg_enum e join pg_type t on t.oid = e.enumtypid group by t.typname`);
  return [columns, indexes, constraints, enums].flatMap((result) => result.rows.map((row) => row.entry)).sort();
}

test('the migrations lead to the database that the code expects', async () => {
  const migrated = await createTestDatabase();
  const expected = new PGlite();
  try {
    for (const statement of await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema))) {
      await expected.exec(statement);
    }
    const [actual, wanted] = await Promise.all([describeDatabase(migrated.server), describeDatabase(expected)]);
    assert.deepEqual({ missing: wanted.filter((entry) => !actual.includes(entry)), unknown: actual.filter((entry) => !wanted.includes(entry)) }, { missing: [], unknown: [] });
  } finally {
    await Promise.all([migrated.close(), expected.close()]);
  }
});

test('every change of the schema has a migration', async () => {
  // Otherwise `db:generate` would put changes into the next migration that the database already has.
  const newest = readdirSync(metaFolder).filter((name) => name.endsWith('_snapshot.json')).sort().at(-1)!;
  const snapshot = JSON.parse(readFileSync(join(metaFolder, newest), 'utf8'));
  assert.deepEqual(await generateMigration(snapshot, generateDrizzleJson(schema, snapshot.id)), []);
});
