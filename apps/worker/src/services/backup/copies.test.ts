import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';

await import('../../test/worker-test-env.js');
const { env } = await import('../../config/env.js');
const { deriveInternalToken } = await import('@vcloudrunner/shared-types/sealed');
const { BackupFileError } = await import('./archive.js');
const { describeFillProblem } = await import('./database-copies.js');
const { assertInside } = await import('./file-copies.js');
const { createInternalApi } = await import('../internal-api.js');

test('a problem in a file is explained by its first line', () => {
  assert.equal(describeFillProblem('psql:/tmp/vcr-1.sql:7: ERROR:  syntax error at or near "tabel"\nLINE 1: create tabel\n'), 'Line 7 of the file: syntax error at or near "tabel"');
  assert.match(describeFillProblem('psql:/tmp/x.sql:2: error: backslash commands are restricted; only \\unrestrict is allowed'), /only SQL is accepted/);
  assert.match(describeFillProblem('pg_restore: error: unsupported version (1.16) in file header'), /newer version of PostgreSQL/);
  assert.equal(describeFillProblem(''), 'The file could not be read.');
});

test('paths cannot leave the stored files', () => {
  assert.equal(assertInside('/a//./b c/'), 'a/b c');
  for (const path of ['../etc', 'a/../../b', 'a\\b', 'a\0b']) assert.throws(() => assertInside(path), { code: 'FOLDER_NOT_FOUND' });
});

test('the internal API passes contents on, and a half one never looks whole', async () => {
  const received: string[] = [];
  const server = createInternalApi({
    databases: {
      dump: async (_target: unknown, consume: (content: Readable) => Promise<void>) => consume(Readable.from(['select ', '1;'])),
      fill: async (content: Readable, target: object) => { let text = ''; for await (const part of content) text += String(part); received.push(`${JSON.stringify(target)} ${text}`); }
    },
    files: {
      list: async () => ({ entries: [] }),
      readFile: async (_volume: string, path: string, consume: (content: Readable, bytes: number) => Promise<void>) => {
        if (path === 'gone') throw new BackupFileError('FILE_NOT_FOUND', 'gone');
        const content = new PassThrough();
        content.write('half');
        setTimeout(() => content.destroy(new Error('Docker went away')), 20);
        await consume(content, 10);
      }
    },
    logger: { error: () => undefined }
  } as never).listen(0, '127.0.0.1');
  await new Promise((done) => server.once('listening', done));
  const call = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${path}`, { ...init, headers: { 'x-internal-token': deriveInternalToken(env.ENCRYPTION_KEY, 'worker-internal-api') } });

  try {
    assert.equal(await (await call('/runtime/database?name=db_shop&server=apps')).text(), 'select 1;');
    assert.equal((await call('/runtime/database?name=db_shop&server=platform&user=u', { method: 'PUT', body: 'x' })).status, 200);
    assert.deepEqual(received, ['{"databaseName":"db_shop","server":"platform","username":"u"} x']);
    assert.equal((await call('/runtime/files/vcloudrunner-data-p1-app-files/content?path=gone')).status, 404);
    await assert.rejects(call('/runtime/files/vcloudrunner-data-p1-app-files/content?path=a').then((answer) => answer.text()));
    assert.equal((await call('/runtime/files/other-volume?path=')).status, 404);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
