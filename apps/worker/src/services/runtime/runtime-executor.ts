import type { DeploymentJobPayload, DeploymentJobSecrets, DeploymentStage } from '@vcloudrunner/shared-types';

export interface RuntimeExecutionResult {
  containerId: string;
  containerName: string;
  imageTag: string;
  internalPort: number;
}

export interface RuntimeExecutionHooks {
  onStage(stage: DeploymentStage): void;
  onLog(line: string, level?: 'info' | 'warn' | 'error'): void;
  signal: AbortSignal;
}

export interface RuntimeExecutor {
  /** Builds and starts a new version next to the current one, and returns once it answers. */
  run(
    job: DeploymentJobPayload,
    secrets: DeploymentJobSecrets,
    hooks: RuntimeExecutionHooks
  ): Promise<RuntimeExecutionResult>;
  /** Removes a new version that will not be used, and brings the previous one back if it was paused. */
  discard(job: DeploymentJobPayload, result: Pick<RuntimeExecutionResult, 'containerId' | 'imageTag'>): Promise<void>;
  /** Stops and removes every older container of a service once the new version is live. */
  retirePrevious(job: DeploymentJobPayload): Promise<void>;
}
