import { rm } from 'node:fs/promises';
import { join } from 'node:path';

import type Docker from 'dockerode';
import { DOCKER_LABELS } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import type { AppNetworks } from './app-networks.js';
import type { DeploymentStateRepository } from './deployment-state.repository.js';
import type { ContainerRuntimeManager } from './runtime/container-runtime-manager.js';
import type { DeploymentImageBuilder } from './runtime/deployment-image-builder.js';

type RetentionState = Pick<DeploymentStateRepository, 'listExpiredImages' | 'listProjectImages' | 'isImageInUse' | 'forgetImage' | 'takeExpiredSnapshots'>;

/** Removes old versions. Only resources that carry this platform's labels are ever touched. */
export class VersionRetention {
  constructor(
    private readonly state: RetentionState,
    private readonly images: Pick<DeploymentImageBuilder, 'removeImage'>,
    private readonly runtime: ContainerRuntimeManager,
    private readonly networks: AppNetworks,
    private readonly docker: Docker
  ) {}

  async removeExpiredVersions(projectId: string, serviceName: string) {
    for (const { image_tag: imageTag } of await this.state.listExpiredImages(projectId, serviceName, env.DEPLOYMENT_VERSIONS_TO_KEEP)) {
      // A rollback shares the image of the version it restored.
      if (await this.state.isImageInUse(imageTag)) {
        continue;
      }
      await this.images.removeImage(imageTag);
      await this.state.forgetImage(imageTag);
      logger.info('removed an old version', { projectId, serviceName, imageTag });
    }

    for (const snapshotId of await this.state.takeExpiredSnapshots(projectId, env.DEPLOYMENT_VERSIONS_TO_KEEP + 1)) {
      await rm(join(env.SNAPSHOT_DIR, `${snapshotId}.tar.gz`), { force: true });
    }
  }

  async removeProject(projectId: string, options: { deleteData: boolean }) {
    const label = [`${DOCKER_LABELS.managed}=true`, `${DOCKER_LABELS.projectId}=${projectId}`];

    for (const container of await this.runtime.listManagedContainers({ projectId })) {
      await this.runtime.stopContainer(container.id);
      await this.runtime.removeContainer(container.id);
    }
    await this.networks.remove(projectId);

    // Images that were downloaded instead of built carry no labels, but the database names them.
    const built = (await this.docker.listImages({ filters: { label } })).flatMap((image) => image.RepoTags ?? []);
    for (const tag of new Set([...built, ...await this.state.listProjectImages(projectId)])) {
      await this.images.removeImage(tag);
    }

    if (options.deleteData) {
      const { Volumes: volumes } = await this.docker.listVolumes({ filters: { label } });
      for (const volume of volumes ?? []) {
        await this.docker.getVolume(volume.Name).remove();
        logger.info('removed the storage of a deleted project', { projectId, volume: volume.Name });
      }
    }
  }
}
