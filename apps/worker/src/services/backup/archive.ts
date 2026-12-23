import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { chown, open, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PassThrough, Transform, type Readable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import { deriveInternalToken, deriveRecoveryKey, openText, sealText } from '@vcloudrunner/shared-types/sealed';
import type { BackupItemResult, RecoveryKey } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

/*
 * A backup is one file:
 *
 *   "VCRBAK1\n" | length of the header | header (JSON, readable) | blocks
 *
 * The blocks hold a compressed tar archive, encrypted with AES-256-GCM. Every block is bound to
 * its position, to the header and to whether it is the last one, so changed, reordered, mixed or
 * cut-off files are recognised. The archive starts with `about.json`, contains every item in
 * parts of known size, and ends with `manifest.json`.
 */
const MAGIC = Buffer.from('VCRBAK1\n');
const BLOCK_BYTES = 1024 * 1024;
const PART_BYTES = 4 * 1024 * 1024;
const TAG_BYTES = 16;
const LAST_BLOCK = 0x80000000;
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_ABOUT_BYTES = 64 * 1024 * 1024;

export class BackupFileError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'BackupFileError';
  }
}

export interface BackupHeader {
  version: 1;
  createdAt: string;
  keys: {
    /** Opens on the server that made the backup. */
    installation: string;
    /** Opens anywhere with the recovery password. */
    recovery?: { salt: string; sealed: string };
  };
}

function damaged() {
  return new BackupFileError('BACKUP_DAMAGED', 'This backup file is damaged or incomplete.');
}

export function createHeader(input: { createdAt: string; dataKey: string; platformKey: string; recovery: RecoveryKey | null }): BackupHeader {
  return {
    version: 1,
    createdAt: input.createdAt,
    keys: {
      installation: sealText(deriveInternalToken(input.platformKey, 'backup'), input.dataKey),
      ...(input.recovery ? { recovery: { salt: input.recovery.salt, sealed: sealText(input.recovery.key, input.dataKey) } } : {})
    }
  };
}

/** Finds the key of a backup, or tells what is missing to open it. */
export async function unlockHeader(header: BackupHeader, platformKey: string, password?: string): Promise<{ dataKey: string } | 'locked' | 'wrong-password'> {
  try {
    return { dataKey: openText(deriveInternalToken(platformKey, 'backup'), header.keys.installation) };
  } catch {
    // Made by another installation.
  }
  if (!header.keys.recovery) {
    throw new BackupFileError('BACKUP_NOT_PORTABLE', 'This backup was made without a recovery password, so only the installation that made it can open it.');
  }
  if (!password) {
    return 'locked';
  }
  try {
    return { dataKey: openText(await deriveRecoveryKey(password, header.keys.recovery.salt), header.keys.recovery.sealed) };
  } catch {
    return 'wrong-password';
  }
}

export async function readHeader(path: string): Promise<{ header: BackupHeader; raw: Buffer; contentStart: number }> {
  const file = await open(path, 'r');
  try {
    const start = Buffer.alloc(MAGIC.length + 4);
    await file.read(start, 0, start.length, 0);
    const length = start.readUInt32BE(MAGIC.length);
    if (!start.subarray(0, MAGIC.length).equals(MAGIC) || length === 0 || length > MAX_HEADER_BYTES) {
      throw new BackupFileError('NOT_A_BACKUP', 'This is not a backup of Vcloudrunner.');
    }
    const raw = Buffer.alloc(length);
    const { bytesRead } = await file.read(raw, 0, length, start.length);
    const header = JSON.parse(raw.subarray(0, bytesRead).toString('utf8')) as BackupHeader;
    if (header.version !== 1 || typeof header.keys?.installation !== 'string') {
      throw new BackupFileError('BACKUP_TOO_NEW', 'This backup was made by a newer version. Update Vcloudrunner first.');
    }
    return { header, raw, contentStart: start.length + length };
  } catch (error) {
    throw error instanceof SyntaxError ? damaged() : error;
  } finally {
    await file.close();
  }
}

function blockCipherInput(rawHeader: Buffer, index: number, word: number) {
  const nonce = Buffer.alloc(12);
  nonce.writeUIntBE(index, 6, 6);
  const binding = Buffer.alloc(36);
  createHash('sha256').update(rawHeader).digest().copy(binding);
  binding.writeUInt32BE(word, 32);
  return { nonce, binding };
}

class Encrypt extends Transform {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private index = 0;

  constructor(private readonly key: Buffer, private readonly rawHeader: Buffer) {
    super();
  }

  private seal(plain: Buffer, last: boolean) {
    const word = (plain.length | (last ? LAST_BLOCK : 0)) >>> 0;
    const { nonce, binding } = blockCipherInput(this.rawHeader, this.index, word);
    this.index += 1;
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce).setAAD(binding);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(word);
    this.push(Buffer.concat([length, cipher.update(plain), cipher.final(), cipher.getAuthTag()]));
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
    this.pending.push(chunk);
    this.pendingBytes += chunk.length;
    if (this.pendingBytes > BLOCK_BYTES) {
      let data = Buffer.concat(this.pending);
      // The rest is kept back, because the last block has to be marked.
      while (data.length > BLOCK_BYTES) {
        this.seal(data.subarray(0, BLOCK_BYTES), false);
        data = data.subarray(BLOCK_BYTES);
      }
      this.pending = [data];
      this.pendingBytes = data.length;
    }
    done();
  }

  override _flush(done: TransformCallback) {
    this.seal(Buffer.concat(this.pending), true);
    done();
  }
}

class Decrypt extends Transform {
  private buffer: Buffer = Buffer.alloc(0);
  private index = 0;
  private finished = false;

  constructor(private readonly key: Buffer, private readonly rawHeader: Buffer) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
    try {
      this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
      for (;;) {
        if (this.buffer.length === 0) break;
        if (this.finished) throw damaged();
        if (this.buffer.length < 4) break;
        const word = this.buffer.readUInt32BE();
        const length = word & ~LAST_BLOCK;
        if (length > BLOCK_BYTES) throw damaged();
        if (this.buffer.length < 4 + length + TAG_BYTES) break;
        const { nonce, binding } = blockCipherInput(this.rawHeader, this.index, word);
        const decipher = createDecipheriv('aes-256-gcm', this.key, nonce).setAAD(binding);
        decipher.setAuthTag(this.buffer.subarray(4 + length, 4 + length + TAG_BYTES));
        const plain = Buffer.concat([decipher.update(this.buffer.subarray(4, 4 + length)), decipher.final()]);
        this.finished = word >= LAST_BLOCK;
        this.index += 1;
        this.buffer = this.buffer.subarray(4 + length + TAG_BYTES);
        this.push(plain);
      }
      done();
    } catch {
      done(damaged());
    }
  }

  override _flush(done: TransformCallback) {
    done(this.finished && this.buffer.length === 0 ? null : damaged());
  }
}

interface Manifest {
  items: BackupItemResult[];
}

/** Writes a backup next to its final place and moves it there when it is complete. */
export async function writeBackup(input: {
  path: string;
  header: BackupHeader;
  dataKey: string;
  about: unknown;
  /** Called one after the other. Null means that there is nothing to store for this item. */
  items: Array<(consume: (content: Readable) => Promise<void>) => Promise<void>>;
}): Promise<{ items: BackupItemResult[]; sizeBytes: number }> {
  const temporary = `${input.path}.part`;
  const rawHeader = Buffer.from(JSON.stringify(input.header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(rawHeader.length);
  const pack = tar.pack();
  const file = createWriteStream(temporary, { mode: 0o600 });
  file.write(Buffer.concat([MAGIC, length, rawHeader]));

  const writing = pipeline(pack, createGzip({ level: 4 }), new Encrypt(Buffer.from(input.dataKey, 'hex'), rawHeader), file);
  const failed = writing.then(() => new Promise<never>(() => undefined));
  failed.catch(() => undefined);
  const add = (name: string, content: Buffer) => Promise.race([
    new Promise<void>((resolve, reject) => {
      const entry = pack.entry({ name, size: content.length }, (error) => (error ? reject(error) : resolve()));
      entry.end(content);
    }),
    failed
  ]);

  try {
    await add('about.json', Buffer.from(JSON.stringify(input.about)));
    const results: BackupItemResult[] = [];
    for (const [index, provide] of input.items.entries()) {
      const hash = createHash('sha256');
      let bytes = 0;
      let part = 0;
      let provided = false;
      await provide(async (content) => {
        provided = true;
        let pending: Buffer[] = [];
        let pendingBytes = 0;
        const flush = async () => {
          const data = Buffer.concat(pending);
          pending = [];
          pendingBytes = 0;
          part += 1;
          await add(`data/${index}/${String(part).padStart(8, '0')}`, data);
        };
        for await (const chunk of content as AsyncIterable<Buffer>) {
          hash.update(chunk);
          bytes += chunk.length;
          pending.push(chunk);
          pendingBytes += chunk.length;
          if (pendingBytes >= PART_BYTES) await flush();
        }
        if (pendingBytes > 0 || part === 0) await flush();
      });
      results.push(provided ? { bytes, sha256: hash.digest('hex') } : { bytes: 0, sha256: '', missing: true });
    }
    await add('manifest.json', Buffer.from(JSON.stringify({ items: results } satisfies Manifest)));
    pack.finalize();
    await writing;
    // The API runs under another user and has to read the file, for example to copy it elsewhere.
    const { uid, gid } = await stat(dirname(input.path));
    await chown(temporary, uid, gid);
    await rename(temporary, input.path);
    return { items: results, sizeBytes: (await stat(input.path)).size };
  } catch (error) {
    pack.destroy();
    await writing.catch(() => undefined);
    await rm(temporary, { force: true });
    throw error;
  }
}

async function collect(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > limit) throw damaged();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * Reads a whole backup once. Each item is handed over as a stream while it is read, and every
 * checksum is compared, so a call that returns has seen an intact file.
 */
export async function readBackup<About>(input: {
  path: string;
  dataKey: string;
  onItem?: (index: number, content: Readable) => Promise<void>;
}): Promise<{ about: About; items: BackupItemResult[] }> {
  const { raw, contentStart } = await readHeader(input.path);
  const extract = tar.extract();
  const seen = new Map<number, { bytes: number; sha256: string }>();
  let about: About | null = null;
  let manifest: Manifest | null = null;
  let current: { index: number; hash: ReturnType<typeof createHash>; bytes: number; stream: PassThrough; consumed: Promise<void> } | null = null;

  const finishItem = async () => {
    if (current) {
      const { index, hash, bytes, stream, consumed } = current;
      current = null;
      stream.end();
      await consumed;
      seen.set(index, { bytes, sha256: hash.digest('hex') });
    }
  };

  const handle = async (name: string, content: Readable) => {
    const index = /^data\/(\d+)\/\d+$/.exec(name)?.[1];
    if (index === undefined) {
      await finishItem();
      const data = await collect(content, MAX_ABOUT_BYTES);
      if (name === 'about.json') about = JSON.parse(data.toString('utf8')) as About;
      if (name === 'manifest.json') manifest = JSON.parse(data.toString('utf8')) as Manifest;
      return;
    }
    if (current?.index !== Number(index)) {
      await finishItem();
      const stream = new PassThrough({ highWaterMark: BLOCK_BYTES });
      const consumed = input.onItem ? input.onItem(Number(index), stream) : new Promise<void>((resolve) => stream.resume().once('end', resolve));
      consumed.catch(() => undefined);
      current = { index: Number(index), hash: createHash('sha256'), bytes: 0, stream, consumed };
    }
    const item = current!;
    const stopped = item.consumed.then(() => new Promise<never>(() => undefined));
    stopped.catch(() => undefined);
    for await (const chunk of content as AsyncIterable<Buffer>) {
      item.hash.update(chunk);
      item.bytes += chunk.length;
      if (!item.stream.write(chunk)) {
        await Promise.race([once(item.stream, 'drain'), stopped]);
      }
    }
  };

  extract.on('entry', (header, content, next) => {
    handle(header.name, content).then(() => next(), (error: unknown) => {
      current?.stream.destroy();
      extract.destroy(error instanceof Error ? error : new Error(String(error)));
    });
  });

  try {
    await pipeline(
      createReadStream(input.path, { start: contentStart }),
      new Decrypt(Buffer.from(input.dataKey, 'hex'), raw),
      createGunzip(),
      extract
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw error instanceof SyntaxError || (typeof code === 'string' && code.startsWith('Z_')) ? damaged() : error;
  }

  const complete = manifest as Manifest | null;
  const intact = about !== null && complete !== null && complete.items.every((item, index) =>
    item.missing ? !seen.has(index) : seen.get(index)?.sha256 === item.sha256 && seen.get(index)?.bytes === item.bytes);
  if (!intact) {
    throw damaged();
  }
  return { about: about!, items: complete!.items };
}
