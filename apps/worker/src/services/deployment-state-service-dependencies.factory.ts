import { createConfiguredDeploymentLogArchiveBuilder } from './archive-build/configured-deployment-log-archive-builder.factory.js';
import type { DeploymentLogArchiveBuilder } from './archive-build/deployment-log-archive-builder.js';
import { createConfiguredDeploymentLogArchiveStore } from './archive-store/configured-deployment-log-archive-store.factory.js';
import { createConfiguredDeploymentLogArchiveUploader } from './archive-upload/configured-deployment-log-archive-uploader.factory.js';
import type { DeploymentLogArchiveUploader } from './archive-upload/deployment-log-archive-uploader.js';
import type { DeploymentLogArchiveStore } from './archive-store/deployment-log-archive-store.js';
import { createDeploymentStateRepository } from './deployment-state.repository.factory.js';
import type { Queryable } from './deployment-state.repository.js';
import type { DeploymentStateServiceDependencies } from './deployment-state.service.js';

export interface CreateDeploymentStateServiceDependenciesOptions {
  pool?: Queryable;
  archiveUploader?: DeploymentLogArchiveUploader;
  archiveStore?: DeploymentLogArchiveStore;
  archiveBuilder?: DeploymentLogArchiveBuilder;
}

export function createDeploymentStateServiceDependencies(
  options: CreateDeploymentStateServiceDependenciesOptions = {}
): DeploymentStateServiceDependencies {
  return {
    repository: createDeploymentStateRepository(options.pool),
    archiveUploader: options.archiveUploader ?? createConfiguredDeploymentLogArchiveUploader(),
    archiveStore: options.archiveStore ?? createConfiguredDeploymentLogArchiveStore(),
    archiveBuilder: options.archiveBuilder ?? createConfiguredDeploymentLogArchiveBuilder()
  };
}
