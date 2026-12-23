import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type Docker from 'dockerode';
import { DOCKER_LABELS } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

import { env } from '../../config/env.js';
import { logger } from '../../logger/logger.js';
import type { ContainerRuntimeManager } from '../runtime/container-runtime-manager.js';
import { BackupFileError } from './archive.js';

const MOUNT = '/vcr-files';

/** Copies what applications stored, through a container that is created but never started. */
export class FileCopies {
  /** Applications that hold still at this moment. The reconciler has to leave them alone. */
  readonly paused = new Set<string>();

  constructor(private readonly docker: Docker, private readonly runtime: ContainerRuntimeManager) {}

  private async withVolume<T>(volumeName: string, work: (container: Docker.Container) => Promise<T>): Promise<T> {
    const own = await this.runtime.findContainerByLabels({ 'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT, 'com.docker.compose.service': 'worker' });
    if (!own) {
      throw new BackupFileError('FILE_COPY_FAILED', 'The deployment service could not find its own image.');
    }
    const { Image: image } = await this.docker.getContainer(own).inspect();
    const container = await this.docker.createContainer({
      Image: image,
      Cmd: ['true'],
      Entrypoint: [],
      Labels: { [DOCKER_LABELS.role]: 'backup-helper' },
      NetworkDisabled: true,
      HostConfig: { Mounts: [{ Type: 'volume', Source: volumeName, Target: MOUNT }] }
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
