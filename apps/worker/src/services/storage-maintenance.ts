import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type Docker from 'dockerode';
import { DOCKER_LABELS, type StorageUsage } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import { projectNetworkName, type AppNetworks } from './app-networks.js';
import type { DeploymentStateRepository } from './deployment-state.repository.js';
import type { DeploymentImageBuilder } from './runtime/deployment-image-builder.js';
import { RuntimeControlError } from './runtime-control.js';

const VERSION_IMAGE = /^vcloudrunner\/[^:]+:([0-9a-f-]{36})$/;
const PLATFORM_IMAGE = /^vcloudrunner-platform\//;
const CLEANUP_INTERVAL_MS = 24 * 60 * 60_000;
/** After a start, everything else comes first. */
const FIRST_CLEANUP_AFTER_MS = 10 * 60_000;

type MaintenanceState = Pick<DeploymentStateRepository, 'listProjectIds' | 'listStoredImages' | 'listActiveDeploymentIds' | 'listSnapshotIds'>;

interface DockerDiskUsage {
  Images?: Array<{ Id: string; RepoTags?: string[] | null; Labels?: Record<string, string> | null; Size: number; SharedSize: number }> | null;
  Volumes?: Array<{ Name: string; CreatedAt?: string; Labels?: Record<string, string> | null; UsageData?: { Size: number } | null }> | null;
  BuildCache?: Array<{ Size: number; InUse: boolean; Shared: boolean }> | null;
}

const sum = (values: number[]) => values.reduce((total, value) => total + Math.max(0, value), 0);

async function directorySize(directory: string): Promise<number> {
  const names = await readdir(directory).catch(() => [] as string[]);
  const sizes = await Promise.all(names.map((name) => stat(join(directory, name)).then((file) => file.size, () => 0)));
  return sum(sizes);
}

/**
 * Shows what uses the disk and removes leftovers. Only things this platform created are ever
 * touched: images it built or recorded, networks and volumes with its labels, and its own folders.
 * Files that an application stored are never removed automatically.
 */
export class StorageMaintenance {
  private nextCleanupAt = Date.now() + FIRST_CLEANUP_AFTER_MS;

  constructor(
    private readonly docker: Docker,
    private readonly state: MaintenanceState,
    private readonly images: Pick<DeploymentImageBuilder, 'removeImage'>,
    private readonly networks: Pick<AppNetworks, 'listProjectNetworks' | 'removeByName'>,
    private readonly directories = { snapshots: env.SNAPSHOT_DIR, builds: env.WORK_DIR, backups: env.BACKUP_DIR }
  ) {}

  /**
   * The name alone does not say who made an image: another copy or an early version of the platform
   * uses the same names. Only images with the label of this platform count as its leftovers.
   */
  private async findUnusedImages(images: Array<{ tags: string[]; labels: Record<string, string> }>) {
    const stored = new Set(await this.state.listStoredImages());
    const active = new Set(await this.state.listActiveDeploymentIds());
    return images.filter((image) => image.labels[DOCKER_LABELS.managed] === 'true').flatMap((image) => image.tags).filter((tag) => {
      const deploymentId = VERSION_IMAGE.exec(tag)?.[1];
      return deploymentId !== undefined && !stored.has(tag) && !active.has(deploymentId);
    });
  }

  async usage(): Promise<StorageUsage> {
    const [usage, projectIds, sourceCopies, backups] = await Promise.all([
      this.docker.df() as Promise<DockerDiskUsage>,
      this.state.listProjectIds(),
      directorySize(this.directories.snapshots),
      directorySize(this.directories.backups)
    ]);
    const known = new Set(projectIds);
    const images = (usage.Images ?? []).map((image) => ({ tags: image.RepoTags ?? [], labels: image.Labels ?? {}, bytes: image.Size - Math.max(0, image.SharedSize) }));
    const unused = new Set(await this.findUnusedImages(images));
    const versions = images.filter((image) => image.tags.some((tag) => VERSION_IMAGE.test(tag)));
    const leftovers = versions.filter((image) => image.tags.every((tag) => unused.has(tag)));
    const volumes = (usage.Volumes ?? []).map((volume) => ({ ...volume, labels: volume.Labels ?? {}, bytes: Math.max(0, volume.UsageData?.Size ?? 0) }));
    const isPlatformVolume = (volume: { labels: Record<string, string> }, name: string) =>
      volume.labels['com.docker.compose.project'] === env.PLATFORM_COMPOSE_PROJECT && volume.labels['com.docker.compose.volume'] === name;
    const cache = usage.BuildCache ?? [];

    return {
      versions: { count: versions.length, bytes: sum(versions.map((image) => image.bytes)) },
      leftovers: { count: leftovers.length, bytes: sum(leftovers.map((image) => image.bytes)) },
      platformBytes: sum(images.filter((image) => image.tags.some((tag) => PLATFORM_IMAGE.test(tag))).map((image) => image.bytes)),
      databaseBytes: sum(volumes.filter((volume) => isPlatformVolume(volume, 'apps_postgres_data')).map((volume) => volume.bytes)),
      sourceCopyBytes: sourceCopies,
      backupBytes: backups,
      // Shared by everything that is built with Docker on this computer.
      buildCacheBytes: sum(cache.filter((entry) => !entry.Shared).map((entry) => entry.Size)),
      files: volumes
        .filter((volume) => volume.labels[DOCKER_LABELS.managed] === 'true' && volume.labels[DOCKER_LABELS.role] === 'app-data')
        .map((volume) => ({
          volume: volume.Name,
          projectId: volume.labels[DOCKER_LABELS.projectId] ?? '',
          projectName: volume.labels[DOCKER_LABELS.projectName] ?? null,
          service: volume.labels[DOCKER_LABELS.service] ?? '',
          bytes: volume.bytes,
          createdAt: volume.CreatedAt ?? null,
          projectExists: known.has(volume.labels[DOCKER_LABELS.projectId] ?? '')
        }))
        .sort((left, right) => right.bytes - left.bytes)
    };
  }

  /** Removes only what can be recreated and belongs to nothing any more. */
  async cleanUp(): Promise<{ versions: number; networks: number; copies: number }> {
    this.nextCleanupAt = Date.now() + CLEANUP_INTERVAL_MS;
    const listed = await this.docker.listImages({ filters: { reference: ['vcloudrunner/*'] } });
    const unused = await this.findUnusedImages(listed.map((image) => ({ tags: image.RepoTags ?? [], labels: image.Labels ?? {} })));
    for (const tag of unused) {
      await this.images.removeImage(tag);
    }

    const expected = new Set((await this.state.listProjectIds()).map(projectNetworkName));
    const networks = (await this.networks.listProjectNetworks()).filter((name) => !expected.has(name));
    for (const name of networks) {
      await this.networks.removeByName(name);
    }

    const copies = await this.removeUnknown(this.directories.snapshots, new Set(await this.state.listSnapshotIds()), /^([0-9a-f-]{36})\.tar\.gz/)
      + await this.removeUnknown(this.directories.builds, new Set(await this.state.listActiveDeploymentIds()), /^([0-9a-f-]{36})$/);
    const result = { versions: unused.length, networks: networks.length, copies };
    if (Object.values(result).some((count) => count > 0)) {
      logger.info('removed leftovers', result);
    }
    return result;
  }

  /** Also soon after each start: a laptop is rarely on for a whole day. */
  async cleanUpDaily() {
    if (Date.now() >= this.nextCleanupAt) {
      await this.cleanUp();
    }
  }

  /** Deletes the files of a project that was deleted before. A person has to ask for each one. */
  async removeLeftoverFiles(volumeName: string) {
    const volume = await this.docker.getVolume(volumeName).inspect().catch(() => null) as { Labels?: Record<string, string> | null } | null;
    const labels = volume?.Labels ?? {};
    if (labels[DOCKER_LABELS.managed] !== 'true' || labels[DOCKER_LABELS.role] !== 'app-data') {
      throw new RuntimeControlError('NOT_FOUND', 'These files do not exist any more.', 404);
    }
    if ((await this.state.listProjectIds()).includes(labels[DOCKER_LABELS.projectId] ?? '')) {
      throw new RuntimeControlError('FILES_IN_USE', 'These files belong to a project that still exists.');
    }
    await this.docker.getVolume(volumeName).remove();
    logger.info('removed the files of a deleted project', { volume: volumeName });
  }

  private async removeUnknown(directory: string, known: Set<string>, pattern: RegExp) {
    let removed = 0;
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      const id = pattern.exec(name)?.[1];
      if (id && !known.has(id)) {
        await rm(join(directory, name), { recursive: true, force: true });
        removed += 1;
      }
    }
    return removed;
  }
}
