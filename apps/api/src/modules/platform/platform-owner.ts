import { asc } from 'drizzle-orm';

import type { DbClient } from '../../db/client.js';
import { users } from '../../db/schema.js';
import type { AuthContext } from '../../plugins/auth-context.js';
import { PlatformOwnerRequiredError } from '../../server/domain-errors.js';

/** The person who set up this installation. Only they may change things that concern all projects. */
export async function ensurePlatformOwner(db: DbClient, actor: Pick<AuthContext, 'role' | 'userId'>) {
  if (actor.role === 'admin') {
    return;
  }
  await ensureFirstAccount(db, actor);
}

/** Stricter: for what belongs to that person and not to the installation, such as their Claude plan. */
export async function ensureFirstAccount(db: DbClient, actor: Pick<AuthContext, 'userId'>) {
  const [owner] = await db.select({ id: users.id }).from(users).orderBy(asc(users.createdAt)).limit(1);
  if (owner?.id !== actor.userId) {
    throw new PlatformOwnerRequiredError();
  }
}
