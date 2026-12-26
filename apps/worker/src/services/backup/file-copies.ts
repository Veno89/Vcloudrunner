import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type Docker from 'dockerode';
import { DOCKER_LABELS, REDIS_SERVICE_NAME } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

import { env } from '../../config/env.js';
import { logger } from '../../logger/logger.js';
import type { ContainerRuntimeManager } from '../runtime/container-runtime-manager.js';
import { decodeMultiplexed } from '../runtime/docker-container-runtime-manager.js';
import { BackupFileError } from './archive.js';

const MOUNT = '/vcr-files';

export interface StoredFolder {
  userId: number;
  groupId: number;
  entries: Array<{ name: string; type: 'file' | 'folder' | 'other'; bytes: number; modifiedAt: string }>;
  /** There are more than fit on a page. */
  more: boolean;
}

/** Runs in a container that sees nothing but the stored files. A link cannot lead out of them. */
const LIST_SCRIPT = `const fs = require('fs'), path = require('path'), root = '${MOUNT}';
const folder = fs.realpathSync(path.join(root, process.argv[1] || ''));
if (folder !== root && !folder.startsWith(root + '/')) process.exit(2);
const names = fs.readdirSync(folder).sort((a, b) => a.localeCompare(b));
const entries = names.slice(0, 500).map((name) => { const file = fs.lstatSync(path.join(folder, name)); return { name, type: file.isDirectory() ? 'folder' : file.isFile() ? 'file' : 'other', bytes: file.size, modifiedAt: file.mtime.toISOString() }; });
const owner = fs.statSync(folder);
process.stdout.write(JSON.stringify({ userId: owner.uid, groupId: owner.gid, entries, more: names.length > 500 }));`;

/** A path below the stored files, without a slash at the start. */
export function assertInside(path: string): string {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..') || path.includes('\0') || path.includes('\\')) {
    throw new BackupFileError('FOLDER_NOT_FOUND', 'This folder does not exist.');
  }
  return parts.join('/');
}

/** Copies what applications stored, through a container that is created but never started. */
export class FileCopies {
  /** Applications that hold still at this moment. The reconciler has to leave them alone. */
  readonly paused = new Set<string>();

  constructor(private readonly docker: Docker, private readonly runtime: ContainerRuntimeManager) {}

  private async withVolume<T>(volumeName: string, work: (container: Docker.Container) => Promise<T>, command = ['true'], readOnly = false): Promise<T> {
    const own = await this.runtime.findContainerByLabels({ 'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT, 'com.docker.compose.service': 'worker' });
    if (!own) {
      throw new BackupFileError('FILE_COPY_FAILED', 'The deployment service could not find its own image.');
    }
    const { Image: image } = await this.docker.getContainer(own).inspect();
    const container = await this.docker.createContainer({
      Image: image,
      Cmd: command,
      Entrypoint: [],
      Labels: { [DOCKER_LABELS.role]: 'backup-helper' },
      NetworkDisabled: true,
      HostConfig: { Mounts: [{ Type: 'volume', Source: volumeName, Target: MOUNT, ReadOnly: readOnly }] }
    });
    try {
      return await work(container);
    } finally {
      await container.remove({ force: true }).catch((error: unknown) => {
        logger.warn('could not remove a backup helper', { message: error instanceof Error ? error.message : String(error) });
      });
    }
  }

  private async volumeExists(name: string) {
    return this.docker.getVolume(name).inspect().then(() => true, () => false);
  }

  /** Files that belong together must not change while they are copied, so the application waits. */
  private async holdStill<T>(projectId: string, volumeName: string, work: () => Promise<T>): Promise<T> {
    const held: string[] = [];
    try {
      for (const container of await this.runtime.listManagedContainers({ projectId })) {
        if (container.state === 'running' && await this.usesVolume(container.id, volumeName)) {
          this.paused.add(container.id);
          held.push(container.id);
          if (container.serviceName === REDIS_SERVICE_NAME) {
            // It keeps the newest changes in memory. An application of that name that is no Redis just refuses.
            await this.runtime.exec(container.id, ['redis-cli', 'save'], 60_000).catch(() => undefined);
          }
          await this.docker.getContainer(container.id).pause();
        }
      }
      return await work();
    } finally {
      for (const id of held) {
        await this.docker.getContainer(id).unpause().catch((error: unknown) => {
          logger.warn('an application could not continue after a backup; it is repaired automatically', { containerId: id, message: error instanceof Error ? error.message : String(error) });
        });
        this.paused.delete(id);
      }
    }
  }

  private async usesVolume(containerId: string, volumeName: string) {
    const details = await this.docker.getContainer(containerId).inspect().catch(() => null);
    return details?.Mounts.some((mount) => mount.Name === volumeName) ?? false;
  }

  /** What is in one folder of the stored files. The application keeps running. */
  async list(volumeName: string, path: string): Promise<StoredFolder> {
    if (!await this.volumeExists(volumeName)) {
      return { userId: 0, groupId: 0, entries: [], more: false };
    }
    return this.withVolume(volumeName, async (container) => {
      await container.start();
      const { StatusCode: code } = await container.wait() as { StatusCode: number };
      const output = decodeMultiplexed(Buffer.from(await container.logs({ stdout: true, stderr: false, follow: false }) as unknown as Buffer));
      if (code !== 0) {
        throw new BackupFileError('FOLDER_NOT_FOUND', 'This folder does not exist any more.');
      }
      return JSON.parse(output) as StoredFolder;
    }, ['node', '-e', LIST_SCRIPT, assertInside(path)], true);
  }

  async readFile(volumeName: string, path: string, consume: (content: Readable, sizeBytes: number) => Promise<void>) {
    const target = assertInside(path);
    if (target === '' || !await this.volumeExists(volumeName)) {
      throw new BackupFileError('FILE_NOT_FOUND', 'This file does not exist any more.');
    }
    await this.withVolume(volumeName, async (container) => {
      const archive = await container.getArchive({ path: `${MOUNT}/${target}` }).catch(() => null) as unknown as Readable | null;
      if (!archive) {
        throw new BackupFileError('FILE_NOT_FOUND', 'This file does not exist any more.');
      }
      const extract = tar.extract();
      let found = false;
      extract.on('entry', (header, entry, next) => {
        if (found || header.type !== 'file') {
          entry.resume();
          entry.on('end', next);
          return;
        }
        found = true;
        consume(entry as unknown as Readable, header.size ?? 0).then(() => next(), (error: unknown) => extract.destroy(error as Error));
      });
      await pipeline(archive, extract);
      if (!found) {
        throw new BackupFileError('FILE_NOT_FOUND', 'Only files can be downloaded.');
      }
    }, undefined, true);
  }

  /** Adds or replaces one file. It belongs to the same user as its folder, so the application can use it. */
  async writeFile(volumeName: string, input: { folder: string; name: string; sizeBytes: number; content: Readable }) {
    const folder = assertInside(input.folder);
    if (!/^[^/\\\0]{1,255}$/.test(input.name) || input.name === '.' || input.name === '..') {
      throw new BackupFileError('FILE_NAME', 'This file name is not possible.');
    }
    if (!await this.volumeExists(volumeName)) {
      throw new BackupFileError('FOLDER_NOT_FOUND', 'The application has not stored anything yet. Start it once first.');
    }
    const { userId, groupId } = await this.list(volumeName, folder);
    await this.withVolume(volumeName, async (container) => {
      const pack = tar.pack();
      const entry = pack.entry({ name: input.name, size: input.sizeBytes, uid: userId, gid: groupId, mode: 0o644 }, (error) => { if (!error) pack.finalize(); });
      const sending = container.putArchive(pack as unknown as NodeJS.ReadableStream, { path: folder ? `${MOUNT}/${folder}` : MOUNT });
      await Promise.all([pipeline(input.content, entry), sending]);
    });
  }

  /** Returns without calling `consume` when nothing was ever stored. */
  async read(input: { volumeName: string; projectId: string }, consume: (content: Readable) => Promise<void>) {
    if (!await this.volumeExists(input.volumeName)) {
      return;
    }
    await this.withVolume(input.volumeName, (container) => this.holdStill(input.projectId, input.volumeName, async () => {
      await consume(await container.getArchive({ path: `${MOUNT}/.` }) as unknown as Readable);
    }));
  }

  async restore(content: Readable, target: { volumeName: string; projectId: string; projectName: string; serviceName: string }) {
    if (await this.volumeExists(target.volumeName)) {
      throw new BackupFileError('FILES_EXIST', 'There are already files at the destination. Nothing was changed.');
    }
    await this.runtime.createVolume(target.volumeName, {
      [DOCKER_LABELS.role]: 'app-data',
      [DOCKER_LABELS.projectId]: target.projectId,
      [DOCKER_LABELS.projectName]: target.projectName,
      [DOCKER_LABELS.service]: target.serviceName
    });
    await this.withVolume(target.volumeName, async (container) => {
      await container.putArchive(content as unknown as NodeJS.ReadableStream, { path: MOUNT });
    });
  }
}

/** Reads a stored folder completely without writing it anywhere. */
export async function countFiles(content: Readable): Promise<number> {
  const extract = tar.extract();
  let files = 0;
  extract.on('entry', (header, entry, next) => {
    files += header.type === 'file' ? 1 : 0;
    entry.on('end', next);
    entry.resume();
  });
  await pipeline(content, extract);
  return files;
}
