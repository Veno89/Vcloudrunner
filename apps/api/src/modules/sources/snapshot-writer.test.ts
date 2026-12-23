import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';

import tar from 'tar-stream';

import { writeSnapshot } from './snapshot-writer.js';

type Entry = [name: string, content: string, type?: 'file' | 'symlink' | 'directory'];

async function archive(entries: Entry[]) {
  const pack = tar.pack();
  for (const [name, content, type = 'file'] of entries) {
    if (type === 'file') pack.entry({ name }, content);
    else pack.entry({ name, type, linkname: '/etc/passwd' });
  }
  pack.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of pack) chunks.push(chunk as Buffer);
  return gzipSync(Buffer.concat(chunks));
}

async function names(path: string) {
  const extract = tar.extract();
  const found: string[] = [];
  extract.on('entry', (header, stream, next) => { found.push(header.name); stream.resume(); stream.on('end', next); });
  extract.end(gunzipSync(await readFile(path)));
  await new Promise((resolve) => extract.on('finish', resolve));
  return found.sort();
}

async function withSnapshot(entries: Entry[], check: (input: { path: string; directory: string; write: () => ReturnType<typeof writeSnapshot> }) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'vcr-snapshot-'));
  const path = join(directory, 'copy.tar.gz');
  const data = await archive(entries);
  try {
    await check({ path, directory, write: () => writeSnapshot(Readable.from([data]), path) });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test('keeps project files, and leaves out ignored files and secrets', async () => {
  await withSnapshot([
    ['.gitignore', 'dist\n*.log\n!keep.log\n/private-notes/\n'],
    ['package.json', '{"name":"shop"}'],
    ['src/sidor/räksmörgås med ägg.ts', 'export {}'],
    ['dist/bundle.js', 'x'], ['debug.log', 'x'], ['keep.log', 'x'], ['private-notes/a.txt', 'x'],
    ['packages/a/.gitignore', 'cache'], ['packages/a/cache/x', 'x'], ['cache/x', 'kept'],
    ['node_modules/x/index.js', 'x'],
    ['.env', 'API_KEY=secret\nDATABASE_URL=postgres://localhost/x\n#OFF=1'], ['.env.local', 'API_KEY=newer'], ['.env.example', 'API_KEY='],
    ['certs/server.pem', 'KEY'], ['.npmrc', '//registry.npmjs.org/:_authToken=abc123'], ['packages/a/.npmrc', 'engine-strict=true']
  ], async ({ path, write }) => {
    const result = await write();

    assert.deepEqual(await names(path), [
      '.env.example', '.gitignore', 'cache/x', 'keep.log', 'package.json', 'packages/a/.gitignore', 'packages/a/.npmrc', 'src/sidor/räksmörgås med ägg.ts'
    ].sort());
    assert.equal(result.fileCount, 8);
    assert.deepEqual(result.filter.environmentValues(), { API_KEY: 'newer', DATABASE_URL: 'postgres://localhost/x' });
    assert.deepEqual(result.filter.privateFiles, ['.env', '.env.local', 'certs/server.pem', '.npmrc']);
    assert.equal(await result.files.read('package.json'), '{"name":"shop"}');
  });
});

test('refuses entries that point outside the folder', async () => {
  const unsafe: Entry[] = [['../evil.txt', 'x'], ['/etc/cron.d/evil', 'x'], ['a/../../b', 'x'], ['link', '', 'symlink'], ['folder\\..\\evil', 'x']];
  for (const entry of unsafe) {
    await withSnapshot([['ok.txt', 'x'], entry], async ({ write, directory }) => {
      await assert.rejects(write(), /cannot be copied safely/, entry[0]);
      assert.deepEqual(await readdir(directory), []);
    });
  }
});

test('explains an empty folder and survives a damaged archive', async () => {
  await withSnapshot([['node_modules/a.js', 'x']], async ({ write }) => {
    await assert.rejects(write(), /no files that can be deployed/);
  });
  const directory = await mkdtemp(join(tmpdir(), 'vcr-snapshot-'));
  await assert.rejects(writeSnapshot(Readable.from([Buffer.from('not an archive')]), join(directory, 'x.tar.gz')));
  assert.deepEqual(await readdir(directory), []);
  await rm(directory, { recursive: true });
});

test('the same files always give the same fingerprint', async () => {
  const hashes: string[] = [];
  for (const content of ['a', 'a', 'b']) {
    await withSnapshot([['index.html', content]], async ({ write }) => { hashes.push((await write()).contentHash); });
  }
  assert.equal(hashes[0], hashes[1]);
  assert.notEqual(hashes[0], hashes[2]);
});
