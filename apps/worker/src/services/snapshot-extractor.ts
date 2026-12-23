import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

import { isSafeRelativePath } from '@vcloudrunner/project-analyzer';
import tar from 'tar-stream';

/** Unpacks regular files only. Links and devices in an archive are refused, not followed. */
export async function extractSnapshot(archivePath: string, targetDirectory: string, signal?: AbortSignal) {
  const extract = tar.extract();

  extract.on('entry', (header, stream, next) => {
    void (async () => {
      if (header.type !== 'file' || !isSafeRelativePath(header.name)) {
        throw new Error(`The project copy contains an entry that is not allowed: ${header.name}`);
      }

      const target = join(targetDirectory, ...header.name.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await pipeline(stream, createWriteStream(target, { mode: header.mode && header.mode & 0o111 ? 0o755 : 0o644, flags: 'wx' }));
    })().then(() => next(), (error: Error) => extract.destroy(error));
  });

  await mkdir(targetDirectory, { recursive: true });
  await pipeline(createReadStream(archivePath), createGunzip(), extract, { signal });
}
