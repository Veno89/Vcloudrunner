import assert from 'node:assert/strict';
import test from 'node:test';

const { checkDomain } = await import('./domain-check.js');
const { env } = await import('../../config/env.js');
const { deriveInternalToken } = await import('@vcloudrunner/shared-types/sealed');

const own = deriveInternalToken(env.ENCRYPTION_KEY, 'domain-check').slice(0, 32);
const check = (answer: { status: number; body: string } | Error) => checkDomain('www.example.com', {
  resolve: async () => undefined,
  get: async () => { if (answer instanceof Error) throw answer; return answer; }
});

test('a domain check tells where the address leads', async () => {
  assert.equal(await checkDomain('missing.example.com', { resolve: async () => { throw new Error('ENOTFOUND'); } }), 'no-address');
  assert.equal(await check({ status: 200, body: `${own}\n` }), 'works');
  assert.equal(await check({ status: 200, body: '<html>Parked domain</html>' }), 'elsewhere');
  assert.equal(await check({ status: 530, body: 'error code: 1033' }), 'tunnel-down');
  assert.equal(await check(Object.assign(new Error('x'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' })), 'no-certificate');
  assert.equal(await check(Object.assign(new Error('x'), { code: 'ECONNREFUSED' })), 'no-answer');
});
