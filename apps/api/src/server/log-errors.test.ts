import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import test from 'node:test';

import Fastify from 'fastify';
import { eq } from 'drizzle-orm';

import { projects, users } from '../db/schema.js';
import { errorHandlerPlugin } from '../plugins/error-handler.js';
import { createTestDatabase } from '../test/database.js';
import { errorSerializers } from './log-errors.js';

test('the log says why something failed, without the values of the query', async () => {
  const database = await createTestDatabase();
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _encoding, done) { lines.push(String(chunk)); done(); } });
  const app = Fastify({ logger: { stream, serializers: errorSerializers } });
  app.register(errorHandlerPlugin);
  app.post('/fail', async () => database.db.insert(projects).values({ userId: owner, name: 'secret-value', slug: 'shop' }));
  let owner = '';
  try {
    const user = await database.addUser();
    await database.addProject(user.id);
    owner = user.id;
    // The project still needs its owner, so the database refuses.
    const error = await Promise.resolve(database.db.delete(users).where(eq(users.id, user.id))).then(() => null, (reason: unknown) => reason);
    app.log.error({ error }, 'backup failed');
    const answer = await app.inject({ method: 'POST', url: '/fail' });
    assert.equal(answer.statusCode, 500);
    assert.doesNotMatch(answer.body, /secret-value|insert into/);

    const written = lines.map((line) => JSON.parse(line));
    const first = written.find((line) => line.error);
    const second = written.find((line) => line.err);
    assert.match(first.error.message, /^Failed query: delete from "users"/);
    assert.match(first.error.cause.message, /violates foreign key constraint/);
    assert.equal(first.error.cause.code, '23503');
    assert.match(second.err.cause.message, /duplicate key/);
    assert.doesNotMatch(lines.join(''), /secret-value/);
  } finally {
    await app.close();
    await database.close();
  }
});
