import assert from 'node:assert/strict';
import test from 'node:test';

import { deriveAccessToken } from '@vcloudrunner/shared-types/sealed';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';

const { env } = await import('../../config/env.js');
const { projects } = await import('../../db/schema.js');
const { createTestDatabase } = await import('../../test/database.js');
const { hashPassword } = await import('../auth/password-utils.js');
const { createAccessRoutes, safeTarget } = await import('./access.routes.js');

test('visitors enter the password once and come to the page they wanted', async () => {
  const database = await createTestDatabase();
  const app = Fastify();
  await app.register(createAccessRoutes({ db: database.db }), { prefix: '/access/v1' });
  const project = await database.addProject((await database.addUser()).id);
  const url = `/access/v1/${project.id}`;
  const send = (payload: string, headers = {}) => app.inject({ method: 'POST', url, payload, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers } });

  try {
    assert.equal((await app.inject({ url })).statusCode, 404, 'an application without a password');
    const hash = await hashPassword('open sesame');
    await database.db.update(projects).set({ name: '<b>Shop</b>', accessPasswordHash: hash }).where(eq(projects.id, project.id));

    const page = await app.inject({ url, headers: { 'x-vcloudrunner-target': '/cart?a="1"&b=2' } });
    assert.equal(page.statusCode, 401);
    assert.match(page.body, /value="\/cart\?a=&#34;1&#34;&#38;b=2"/);
    assert.ok(!page.body.includes('<b>Shop'));
    assert.ok(!page.body.includes(hash));

    const wrong = await send('password=nope&to=%2Fcart');
    assert.equal(wrong.statusCode, 401);
    assert.match(wrong.body, /not the right password/);
    assert.equal(wrong.headers['set-cookie'], undefined);

    const right = await send('password=open+sesame&to=%2Fcart%3Fa%3D1');
    assert.equal(right.statusCode, 303);
    assert.equal(right.headers.location, '/cart?a=1');
    const cookie = String(right.headers['set-cookie']);
    assert.ok(cookie.startsWith(`vcloudrunner_access_${project.id.slice(0, 8)}=${deriveAccessToken(env.ENCRYPTION_KEY, project.id, hash)}; Path=/;`));
    assert.match(cookie, /HttpOnly; SameSite=Lax$/);
    const guess = (ip: string) => app.inject({ method: 'POST', url, payload: 'password=nope', remoteAddress: ip, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const answers = [];
    for (let attempt = 0; attempt < 11; attempt += 1) answers.push((await guess('203.0.113.9')).statusCode);
    assert.deepEqual(answers, [...Array(10).fill(401), 429]);
    assert.match((await guess('203.0.113.9')).body, /too many attempts/);
    assert.equal((await guess('203.0.113.10')).statusCode, 401, 'somebody else may still try');
    assert.match(String((await send('password=open+sesame', { 'cf-visitor': '{"scheme":"https"}' })).headers['set-cookie']), /; Secure$/);
  } finally {
    await app.close();
    await database.close();
  }
});

test('nobody is led to another website after the password', () => {
  for (const value of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', '/.vcloudrunner/sign-in', undefined]) assert.equal(safeTarget(value), '/');
  assert.equal(safeTarget('/world/7?x=%20#y'), '/world/7?x=%20#y');
});
