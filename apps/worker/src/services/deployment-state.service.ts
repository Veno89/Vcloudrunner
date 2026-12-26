import type { DeploymentStage } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import type { DeploymentStateRepository, SuccessInput } from './deployment-state.repository.js';

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export class DeploymentStateService {
  constructor(
    private readonly repository: DeploymentStateRepository,
    /** Whether the work for a deployment still waits or is being done. */
    private readonly isInQueue: (deploymentId: string) => Promise<boolean> = async () => false
  ) {}

  getStatus(deploymentId: string) {
    return this.repository.getStatus(deploymentId);
  }

  async markBuilding(deploymentId: string) {
    await this.repository.markBuilding(deploymentId);
  }

  async markRunning(input: SuccessInput) {
    await this.repository.markRunning(input);
  }

  async markStage(deploymentId: string, stage: DeploymentStage) {
    await this.repository.markStage(deploymentId, stage);
  }

  async markFailed(deploymentId: string, message: string, code = 'DEPLOYMENT_FAILED') {
    await this.repository.markStatusFailed(deploymentId, { code, message });
    await this.appendTransitionLogBestEffort({
      deploymentId,
      level: 'error',
      message,
      action: 'failed'
    });
    await this.enforceRetentionBestEffort(deploymentId);
  }

  async markStopped(deploymentId: string, message: string) {
    await this.repository.markStatusStopped(deploymentId);
    await this.appendTransitionLogBestEffort({
      deploymentId,
      level: 'warn',
      message,
      action: 'stopped'
    });
    await this.enforceRetentionBestEffort(deploymentId);
  }

  async isCancellationRequested(deploymentId: string) {
    return this.repository.isCancellationRequested(deploymentId);
  }

  async appendLog(deploymentId: string, message: string, level = 'info') {
    await this.repository.insertLog({ deploymentId, level, message });
    await this.enforceRetentionBestEffort(deploymentId);
  }

  async appendLogs(deploymentId: string, lines: Array<{ level: string; message: string }>) {
    await this.repository.insertLogs(deploymentId, lines);
    await this.enforceRetentionBestEffort(deploymentId);
  }

  async pruneLogsByRetentionWindow() {
    await this.repository.pruneLogsByRetentionWindow();
  }

  async recoverStuckDeployments() {
    const rows = await this.repository.listStuckDeployments();
    let recoveredCount = 0;

    for (const row of rows) {
      const reason = row.status === 'queued'
        ? `DEPLOYMENT_STUCK_RECOVERY: queued deployment exceeded ${env.DEPLOYMENT_STUCK_QUEUED_MAX_AGE_MINUTES} minutes`
        : `DEPLOYMENT_STUCK_RECOVERY: building deployment exceeded ${env.DEPLOYMENT_STUCK_BUILDING_MAX_AGE_MINUTES} minutes`;

      try {
        // It only waits for others, or the computer was asleep. Then it is not lost.
        if (await this.isInQueue(row.id)) {
          continue;
        }
        await this.markFailed(row.id, reason, 'DEPLOYMENT_STUCK');
        recoveredCount += 1;
      } catch (error) {
        logger.warn('stuck deployment recovery failed for one deployment', {
          deploymentId: row.id,
          status: row.status,
          message: getErrorMessage(error)
        });
      }
    }

    return recoveredCount;
  }

  private async enforceRetentionBestEffort(deploymentId: string) {
    try {
      await this.repository.enforceRetentionForDeployment(deploymentId);
    } catch (error) {
      logger.warn('deployment log retention enforcement failed after write', {
        deploymentId,
        message: getErrorMessage(error)
      });
    }
  }

  private async appendTransitionLogBestEffort(input: {
    deploymentId: string;
    level: string;
    message: string;
    action: 'failed' | 'stopped';
  }) {
    try {
      await this.repository.insertLog({
        deploymentId: input.deploymentId,
        level: input.level,
        message: input.message
      });
    } catch (error) {
      logger.warn(`deployment ${input.action} log insert failed after status update`, {
        deploymentId: input.deploymentId,
        message: getErrorMessage(error)
      });
    }
  }
}
