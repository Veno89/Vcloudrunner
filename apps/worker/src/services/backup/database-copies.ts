import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { PassThrough, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type Docker from 'dockerode';
import type { BackupDatabase, BackupDatabaseRole } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

import { env } from '../../config/env.js';
import type { ContainerRuntimeManager } from '../runtime/container-runtime-manager.js';
import { BackupFileError } from './archive.js';

const TIMEOUT_MS = 60 * 60_000;
const PART_BYTES = 4 * 1024 * 1024;
const SAFE_NAME = /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/;
const SERVICES = { apps: 'apps-postgres', platform: 'postgres' } as const;

/*
 * Restores a dump under another user. Rights are applied afterwards in a separate step, because
 * the dump names the user it came from, which may not exist here or belong to another project.
 * $1 dump, $2 database, $3 user, $4 previous user
 */
const RESTORE_SCRIPT = `set -e
RIGHTS='^[0-9]+; [0-9]+ [0-9]+ (DEFAULT )?ACL '
pg_restore -l "$1" > "$1.all"
grep -vE "$RIGHTS" "$1.all" > "$1.list" || true
grep -E "$RIGHTS" "$1.all" > "$1.rights" || true
pg_restore -U postgres -L "$1.list" --no-owner --role="$3" --single-transaction --exit-on-error -d "$2" "$1"
if [ -s "$1.rights" ]; then
  pg_restore -L "$1.rights" --no-owner -f "$1.sql" "$1"
  { echo "SET ROLE \\"$3\\";"; sed "s/\\b$4\\b/$3/g" "$1.sql"; } | psql -U postgres -v ON_ERROR_STOP=1 --single-transaction -q -d "$2" -f - > /dev/null
fi`;

/** Copies databases with the tools of the database server itself, so versions always match. */
export class DatabaseCopies {
  constructor(private readonly docker: Docker, private readonly runtime: ContainerRuntimeManager) {}

  private async server(kind: keyof typeof SERVICES) {
    const id = await this.runtime.findContainerByLabels({
      'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT,
      'com.docker.compose.service': SERVICES[kind]
    });
    if (!id) {
      throw new BackupFileError('DATABASE_SERVER_UNAVAILABLE', 'The database server is not running.');
    }
    return id;
  }

  private async run(container: string, command: string[], purpose: string) {
    const { exitCode, output } = await this.runtime.exec(container, command, TIMEOUT_MS);
    if (exitCode !== 0) {
      throw new BackupFileError('DATABASE_COPY_FAILED', `${purpose} failed: ${output.trim().slice(-800)}`);
    }
    return output;
  }

  private sql(container: string, database: string, statement: string, purpose: string) {
    return this.run(container, ['psql', '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-Atc', statement], purpose);
  }

  private async removeTemporary(container: string, path: string) {
    await this.runtime.exec(container, ['sh', '-c', 'rm -rf "$1" "$1".*', 'sh', path], 60_000).catch(() => undefined);
  }

  /** Roles the project created for itself. A dump mentions them, but does not contain them. */
  async readRoles(database: Pick<BackupDatabase, 'username' | 'databaseName' | 'server'>): Promise<BackupDatabaseRole[]> {
    assertSafe(database.username, database.databaseName);
    const container = await this.server(database.server);
    const text = await this.sql(container, 'postgres', `
      with created as (
        select granted.* from pg_auth_members m join pg_authid granted on granted.oid = m.roleid join pg_authid owner on owner.oid = m.member
        where owner.rolname = '${database.username}' and m.admin_option and granted.rolname <> owner.rolname
      )
      select coalesce(json_agg(json_build_object(
        'name', c.rolname, 'canLogin', c.rolcanlogin, 'passwordHash', c.rolpassword,
        'memberOf', (select coalesce(json_agg(parent.rolname), '[]') from pg_auth_members m join created parent on parent.oid = m.roleid where m.member = c.oid),
        'canConnect', has_database_privilege(c.oid, '${database.databaseName}', 'CONNECT')
      )), '[]') from created c`, 'Reading database users');
    return JSON.parse(text) as BackupDatabaseRole[];
  }

  async dump(database: { databaseName: string; server: 'apps' | 'platform' }, consume: (content: Readable) => Promise<void>) {
    assertSafe(database.databaseName);
    const container = await this.server(database.server);
    const path = `/tmp/vcr-${randomUUID()}`;
    try {
      await this.run(container, ['pg_dump', '-U', 'postgres', '-Fc', '-Z', '1', '-f', path, database.databaseName], `Copying the database ${database.databaseName}`);
      const archive = await this.docker.getContainer(container).getArchive({ path }) as unknown as Readable;
      const extract = tar.extract();
      const content = new PassThrough();
      extract.on('entry', (_header, entry, next) => {
        entry.on('end', next);
        entry.on('error', (error) => content.destroy(error));
        entry.pipe(content);
      });
      const reading = pipeline(archive, extract);
      reading.catch((error: unknown) => content.destroy(error as Error));
      await consume(content);
      await reading;
    } finally {
      await this.removeTemporary(container, path);
    }
  }

  /** Puts a stream of unknown length into a container as one file. */
  private async upload(container: string, content: Readable, path: string) {
    const name = path.slice('/tmp/'.length);
    const pack = tar.pack();
    const sending = this.docker.getContainer(container).putArchive(pack, { path: '/tmp' });
    const failed = sending.then(() => new Promise<never>(() => undefined));
    failed.catch(() => undefined);
    let part = 0;
    const add = async (data: Buffer) => {
      part += 1;
      const entry = pack.entry({ name: `${name}.parts/${String(part).padStart(8, '0')}`, size: data.length });
      if (!entry.write(data)) await Promise.race([once(entry, 'drain'), failed]);
      entry.end();
      await Promise.race([new Promise((done) => setImmediate(done)), failed]);
    };

    let pending: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of content as AsyncIterable<Buffer>) {
      pending.push(chunk);
      bytes += chunk.length;
      if (bytes >= PART_BYTES) {
        await add(Buffer.concat(pending));
        pending = [];
        bytes = 0;
      }
    }
    await add(Buffer.concat(pending));
    pack.finalize();
    await sending;
    await this.run(container, ['sh', '-c', 'cat "$1".parts/* > "$1" && rm -rf "$1".parts', 'sh', path], 'Preparing the database copy');
  }

  /** Fills a new, empty database. */
  async restore(content: Readable, target: { databaseName: string; username: string; previousUsername: string; roles: BackupDatabaseRole[] }) {
    assertSafe(target.databaseName, target.username, target.previousUsername, ...target.roles.flatMap((role) => [role.name, ...role.memberOf]));
    const container = await this.server('apps');
    const path = `/tmp/vcr-${randomUUID()}`;
    try {
      await this.upload(container, content, path);
      if (target.roles.length > 0) {
        await this.sql(container, 'postgres', createRolesStatement(target), 'Creating database users');
      }
      await this.run(container, ['sh', '-c', RESTORE_SCRIPT, 'sh', path, target.databaseName, target.username, target.previousUsername], 'Restoring the database');
    } finally {
      await this.removeTemporary(container, path);
    }
  }

  /** Proves that a dump can be used, in a database that exists only for this moment. */
  async tryRestore(content: Readable): Promise<number> {
    const container = await this.server('apps');
    const path = `/tmp/vcr-${randomUUID()}`;
    const database = `vcr_check_${randomUUID().replace(/-/g, '')}`;
    try {
      await this.upload(container, content, path);
      await this.sql(container, 'postgres', `create database ${database}`, 'Creating a test database');
      await this.run(container, ['pg_restore', '-U', 'postgres', '--no-owner', '--no-acl', '--exit-on-error', '-d', database, path], 'The test restore');
      return Number((await this.sql(container, database, `select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'information_schema')`, 'Counting tables')).trim());
    } finally {
      await this.runtime.exec(container, ['psql', '-U', 'postgres', '-d', 'postgres', '-c', `drop database if exists ${database} with (force)`], 60_000).catch(() => undefined);
      await this.removeTemporary(container, path);
    }
  }
}

function assertSafe(...names: string[]) {
  if (!names.every((name) => SAFE_NAME.test(name))) {
    throw new BackupFileError('BACKUP_DAMAGED', 'This backup contains a database name that is not allowed.');
  }
}

/** Creates missing roles without ever changing one that exists. */
export function createRolesStatement(target: { databaseName: string; username: string; roles: BackupDatabaseRole[] }) {
  const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
  const statements = target.roles.flatMap((role) => {
    const hash = role.passwordHash && /^SCRAM-SHA-256\$[\w$:+/=]+$/.test(role.passwordHash) ? ` password ${quote(role.passwordHash)}` : '';
    return [
      // A manipulated backup must not hand out the rights of the server or of another project.
      `if exists (select 1 from pg_roles r where r.rolname = ${quote(role.name)} and (r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolname like 'pg\\_%' or exists (select 1 from pg_database d where d.datdba = r.oid))) then raise exception 'The database user ${role.name} already exists and belongs to something else'; end if;`,
      `if not exists (select 1 from pg_roles where rolname = ${quote(role.name)}) then create role "${role.name}" ${role.canLogin ? 'login' : 'nologin'}${hash}; end if;`,
      `grant "${role.name}" to "${target.username}" with admin option;`,
      ...(role.canConnect ? [`grant connect on database "${target.databaseName}" to "${role.name}";`] : [])
    ];
  });
  const memberships = target.roles.flatMap((role) => role.memberOf.map((parent) => `grant "${parent}" to "${role.name}";`));
  return `do $vcr$ begin ${[...statements, ...memberships].join(' ')} end $vcr$`;
}
