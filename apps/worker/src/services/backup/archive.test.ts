import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test, { afterEach, beforeEach } from 'node:test';

import { deriveRecoveryKey } from '@vcloudrunner/shared-types/sealed';

import { createHeader, readBackup, readHeader, unlockHeader, writeBackup } from './archive.js';

const PLATFORM_KEY = 'a'.repeat(32);
const dataKey = randomBytes(32).toString('hex');
let directory: string;
let path: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vcr-backup-'));
  path = join(directory, 'one.vcrbackup');
});
afterEach(() => rm(directory, { recursive: true, force: true }));

async function write(contents: Array<Buffer | null>, recoveryPassword?: string) {
  const salt = '00'.repeat(16);
  const header = createHeader({ createdAt: '2026-01-01T00:00:00Z', dataKey, platformKey: PLATFORM_KEY, recovery: recoveryPassword ? { salt, key: await deriveRecoveryKey(recoveryPassword, salt) } : null });
  return writeBackup({
    path, header, dataKey, about: { secret: 'värde' },
    items: contents.map((content) => async (consume) => {
      if (content) await consume(Readable.from([content.subarray(0, 10), content.subarray(10)]));
    })
  });
}

test('a backup returns exactly what was stored, also large, empty and missing items', async () => {
  const large = randomBytes(9 * 1024 * 1024);
  const written = await write([large, Buffer.alloc(0), null, Buffer.from('last')]);
  const received: Record<number, Buffer> = {};
  const { about, items } = await readBackup<{ secret: string }>({
    path, dataKey,
    onItem: async (index, content) => {
      const chunks: Buffer[] = [];
      for await (const chunk of content) chunks.push(chunk as Buffer);
      received[index] = Buffer.concat(chunks);
    }
  });
  assert.equal(about.secret, 'värde');
  assert.ok(received[0]!.equals(large));
  assert.equal(received[1]!.length, 0);
  assert.equal(received[2], undefined);
  assert.equal(received[3]!.toString(), 'last');
  assert.deepEqual(items, written.items);
  assert.equal(items[2]!.missing, true);
  assert.deepEqual(await readdir(directory), ['one.vcrbackup']);
});

test('nothing of the content is readable in the file', async () => {
  await write([Buffer.from('personal data of a member')], 'correct horse');
  const file = (await readFile(path)).toString('latin1');
  assert.ok(!file.includes('personal') && !file.includes('about.json') && !file.includes(dataKey));
});

test('changed, cut-off and extended files are recognised', async () => {
  await write([randomBytes(3 * 1024 * 1024)]);
  const original = await readFile(path);
  const { contentStart } = await readHeader(path);
  const flipped = Buffer.from(original);
  flipped[contentStart + 1000]! ^= 1;
  const header = Buffer.from(original);
  header[contentStart - 5]! ^= 1;
  const oneBlock = 4 + 1024 * 1024 + 16;
  for (const broken of [flipped, original.subarray(0, original.length - 1), original.subarray(0, contentStart + oneBlock), Buffer.concat([original, Buffer.from('x')]), Buffer.concat([original.subarray(0, contentStart), original.subarray(contentStart + oneBlock)]), header]) {
    await writeFile(path, broken);
    await assert.rejects(readBackup({ path, dataKey }), { code: 'BACKUP_DAMAGED' });
  }
  await writeFile(path, 'hello world, this is a text');
  await assert.rejects(readHeader(path), { code: 'NOT_A_BACKUP' });
});

test('another installation needs the recovery password', async () => {
  await write([], 'correct horse');
  const { header } = await readHeader(path);
  assert.deepEqual(await unlockHeader(header, PLATFORM_KEY), { dataKey });
  assert.equal(await unlockHeader(header, 'b'.repeat(32)), 'locked');
  assert.equal(await unlockHeader(header, 'b'.repeat(32), 'wrong'), 'wrong-password');
  assert.deepEqual(await unlockHeader(header, 'b'.repeat(32), 'correct horse'), { dataKey });
  await write([]);
  await assert.rejects(unlockHeader((await readHeader(path)).header, 'b'.repeat(32), 'any'), { code: 'BACKUP_NOT_PORTABLE' });
});

test('a failing source or target stops the work and leaves no partial file', async () => {
  const header = createHeader({ createdAt: '', dataKey, platformKey: PLATFORM_KEY, recovery: null });
  await assert.rejects(writeBackup({ path, header, dataKey, about: {}, items: [async () => { throw new Error('dump failed'); }] }), /dump failed/);
  assert.deepEqual(await readdir(directory), []);
  await write([randomBytes(9 * 1024 * 1024)]);
  await assert.rejects(readBackup({ path, dataKey, onItem: async (_index, content) => { content.once('data', () => undefined); throw new Error('disk full'); } }), /disk full/);
});
