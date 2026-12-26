import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

const { env } = await import('../../config/env.js');
const { AuthService } = await import('./auth.service.js');
const { users } = await import('../../db/schema.js');
const { RegistrationClosedError } = await import('../../server/domain-errors.js');

const actor = { userId: '00000000-0000-0000-0000-000000000010', role: 'user' as const, scopes: ['projects:read' as const] };
const operator = { id: actor.userId, name: 'Operator', email: 'operator@example.com' };

function createDatabase(options: { users?: unknown[]; saved?: unknown[] } = {}) {
  const inserted: Array<{ table: unknown; value: Record<string, unknown> }> = [];
  const client = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => options.users ?? [] }), limit: async () => options.users ?? [] }) }),
    insert: (table: unknown) => ({
      values: (value: Record<string, unknown>) => {
        inserted.push({ table, value });
        const returning = async () => options.saved ?? [{ id: 'new-user', ...value }];
        return { returning, onConflictDoUpdate: () => ({ returning }), then: (done: (rows: unknown[]) => void) => done([]) };
      }
    }),
    execute: async () => undefined,
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(client)
  };
  return { client: client as never, inserted };
}

test('getViewer returns the account of the token', async () => {
  const viewer = await new AuthService(createDatabase({ users: [operator] }).client).getViewer(actor);
  assert.deepEqual(viewer, { ...actor, user: operator });
});

test('getViewer still says who is signed in when the account is gone', async () => {
  const viewer = await new AuthService(createDatabase().client).getViewer(actor);
  assert.deepEqual(viewer, { ...actor, user: null });
});

test('upsertViewerProfile saves the name and a tidy email address', async () => {
  const { client, inserted } = createDatabase({ saved: [operator] });
  const viewer = await new AuthService(client).upsertViewerProfile(actor, { name: 'Operator', email: ' Operator@Example.com ' });

  assert.deepEqual(inserted[0]?.value, { id: actor.userId, name: 'Operator', email: 'operator@example.com' });
  assert.deepEqual(viewer.user, operator);
});

test('the first account owns the installation, and nobody can register after it', async () => {
  const input = { name: 'Owner', email: 'Owner@example.com', password: 'long enough password' };

  const first = createDatabase();
  const session = await new AuthService(first.client).register(input);
  assert.equal(session.viewer.user?.email, 'owner@example.com');
  assert.ok(session.token.length >= 32);

  const second = createDatabase({ users: [operator] });
  await assert.rejects(new AuthService(second.client).register(input), RegistrationClosedError);
  assert.equal(second.inserted.some(({ table }) => table === users), false);

  env.ALLOW_REGISTRATION = true;
  try {
    await new AuthService(second.client).register(input);
    assert.equal(second.inserted.some(({ table }) => table === users), true);
  } finally {
    env.ALLOW_REGISTRATION = false;
  }
});
