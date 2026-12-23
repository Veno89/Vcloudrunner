import { statfs } from 'node:fs/promises';

import { env } from '../config/env.js';

/** The filesystem that holds Docker's data, seen from inside the worker. */
export async function readDockerDisk(): Promise<{ totalBytes: number; freeBytes: number } | null> {
  const disk = await statfs(env.DOCKER_DATA_PROBE_PATH || env.WORK_DIR).catch(() => null);
  return disk ? { totalBytes: disk.blocks * disk.bsize, freeBytes: disk.bavail * disk.bsize } : null;
}

export async function readFreeDiskBytes(): Promise<number | null> {
  return (await readDockerDisk())?.freeBytes ?? null;
}
