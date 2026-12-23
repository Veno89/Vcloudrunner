import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import { isSafeRelativePath, type ProjectFiles } from '@vcloudrunner/project-analyzer';
import tar from 'tar-stream';

import { SnapshotRejectedError } from '../../server/domain-errors.js';
import { SnapshotFilter, isAnalysisFile } from './snapshot-filter.js';

const MAX_FILES = 60_000;
const MAX_UNPACKED_BYTES = 2 * 1024 ** 3;
const MAX_ANALYSIS_FILE_BYTES = 512 * 1024;
const MAX_ANALYSIS_BYTES = 32 * 1024 ** 2;

export interface WrittenSnapshot {
  fileCount: number;
  sizeBytes: number;
  contentHash: string;
  files: ProjectFiles;
  filter: SnapshotFilter;
}

async function readAll(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= limit) {
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

/**
 * Turns the archive sent by the folder helper into an immutable copy that contains only what a
 * deployment needs. Nothing is unpacked to disk here, and only plain files are accepted.
 */
export async function writeSnapshot(
  source: Readable,
  targetPath: string,
  onProgress: (fileCount: number, sizeBytes: number) => void = () => undefined
): Promise<WrittenSnapshot> {
  const filter = new SnapshotFilter();
  const paths: string[] = [];
  const seen = new Set<string>();
  const texts = new Map<string, string>();
  const hash = createHash('sha256');
  let analysisBytes = 0;
  let received = 0;
  let sizeBytes = 0;

  const input = tar.extract();
  const output = tar.pack();
  const temporaryPath = `${targetPath}.partial`;
  const accept = (path: string, content: Buffer) => {
    if (path.split('/').at(-1) === '.gitignore') {
      filter.addIgnoreFile(path, content.toString('utf8'));
    }
    if (isAnalysisFile(path) && content.length <= MAX_ANALYSIS_FILE_BYTES && analysisBytes + content.length <= MAX_ANALYSIS_BYTES) {
      analysisBytes += content.length;
      texts.set(path, content.toString('utf8'));
    }
  };

  input.on('entry', (header, stream, next) => {
    void (async () => {
      const path = header.name.normalize('NFC');
      if (header.type !== 'file' || !isSafeRelativePath(path)) {
        throw new SnapshotRejectedError('SNAPSHOT_INVALID', 'The project folder contains an entry that cannot be copied safely.');
      }

      received += 1;
      const size = header.size ?? 0;
      if (received > MAX_FILES || sizeBytes + size > MAX_UNPACKED_BYTES) {
        throw new SnapshotRejectedError('SNAPSHOT_TOO_LARGE', 'The project folder is too large. Choose the folder of the project itself, or list folders that are not needed in a .gitignore file.');
      }

      const decision = seen.has(path) ? 'ignored' : filter.decide(path);
      if (decision === 'environment') {
        filter.addEnvironmentFile(path, await readAll(stream, MAX_ANALYSIS_FILE_BYTES));
        return;
      }
      if (decision !== 'keep') {
        stream.resume();
        await new Promise((resolve) => stream.on('end', resolve));
        return;
      }

      seen.add(path);
      const entry = { name: path, size, mode: 0o644, mtime: new Date(0) };
      if (path.endsWith('.npmrc') || path.endsWith('.gitignore') || isAnalysisFile(path)) {
        const content = await readAll(stream, Number.POSITIVE_INFINITY);
        // A registry password in clear text must not end up in an image.
        if (path.endsWith('.npmrc') && /_(authToken|password|auth)\s*=\s*(?!\$\{)\S/.test(content.toString('utf8'))) {
          filter.withhold(path);
          return;
        }
        accept(path, content);
        hash.update(`${path}\0${size}\0`).update(content);
        await new Promise<void>((resolve, reject) => output.entry(entry, content, (error) => (error ? reject(error) : resolve())));
      } else {
        hash.update(`${path}\0${size}\0`);
        await new Promise<void>((resolve, reject) => {
          const target = output.entry(entry, (error) => (error ? reject(error) : resolve()));
          stream.on('data', (chunk: Buffer) => hash.update(chunk));
          stream.on('error', reject);
          stream.pipe(target);
        });
      }

      paths.push(path);
      sizeBytes += size;
      if (paths.length % 200 === 0) {
        onProgress(paths.length, sizeBytes);
      }
    })().then(() => next(), (error: Error) => input.destroy(error));
  });
  input.on('finish', () => output.finalize());
  input.on('error', (error) => output.destroy(error));

  await mkdir(dirname(targetPath), { recursive: true });
  try {
    await Promise.all([
      pipeline(source, createGunzip(), input),
      pipeline(output, new Transform({ transform: (chunk, _encoding, done) => done(null, chunk) }), createGzip({ level: 4 }), createWriteStream(temporaryPath))
    ]);

    if (paths.length === 0) {
      throw new SnapshotRejectedError('SNAPSHOT_EMPTY', 'The folder contains no files that can be deployed.');
    }

    await rename(temporaryPath, targetPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }

  onProgress(paths.length, sizeBytes);
  return {
    fileCount: paths.length,
    sizeBytes,
    contentHash: hash.digest('hex'),
    files: { paths, read: async (path) => texts.get(path) ?? null },
    filter
  };
}
