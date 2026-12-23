import type { DeploymentJobPayload, DeploymentJobSecrets } from '@vcloudrunner/shared-types';

import type { RuntimeExecutionHooks } from './runtime-executor.js';

export interface PreparedImage {
  imageTag: string;
  /** Built from a Dockerfile this platform wrote, so it is known to run without privileges. */
  generated: boolean;
}

export interface DeploymentImageBuilder {
  prepareImage(
    job: DeploymentJobPayload,
    secrets: DeploymentJobSecrets,
    hooks: RuntimeExecutionHooks
  ): Promise<PreparedImage>;
  removeImage(imageTag: string): Promise<void>;
}
