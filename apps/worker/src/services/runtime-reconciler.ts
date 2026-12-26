import type { AppNetworks } from './app-networks.js';
import type { DeploymentContainerRow } from './deployment-state.repository.js';
import type { IngressManager } from './ingress/ingress-manager.js';
import type { ContainerRuntimeManager, ManagedContainerSummary } from './runtime/container-runtime-manager.js';

interface ReconcilerState {
  listDeploymentContainers(): Promise<DeploymentContainerRow[]>;
  findDeploymentContainer(deploymentId: string): Promise<DeploymentContainerRow | null>;
  listActiveDeploymentIds(): Promise<string[]>;
  listBusyServices(): Promise<Array<{ projectId: string; serviceName: string }>>;
  markFailed(deploymentId: string, message: string, code?: string): Promise<void>;
}

interface ReconcilerLogger {
  info(message: string, metadata?: Record<string, unknown>): void;
  warn(message: string, metadata?: Record<string, unknown>): void;
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Brings Docker in line with what the database says should run. It repairs the effects of
 * restarts and crashes, and never starts an application that a person stopped.
 */
export class RuntimeReconciler {
  private running = false;

  constructor(
    private readonly state: ReconcilerState,
    private readonly runtime: ContainerRuntimeManager,
    private readonly networks: AppNetworks,
    private readonly ingress: IngressManager,
    private readonly logger: ReconcilerLogger,
    /** Containers that a backup holds still at this moment. */
    private readonly heldByBackup: ReadonlySet<string> = new Set(),
    /** Projects that are being deleted. Repairing them would bring back what was just removed. */
    private readonly beingRemoved: ReadonlySet<string> = new Set(),
    /** Deployments that a person is starting at this moment. */
    private readonly beingStarted: ReadonlySet<string> = new Set()
  ) {}

  async reconcile(): Promise<{ started: number; stopped: number; removed: number; lost: number }> {
    const result = { started: 0, stopped: 0, removed: 0, lost: 0 };
    if (this.running) {
      return result;
    }

    this.running = true;
    try {
      // Services with a deployment in progress belong to the deployment, not to this sweep.
      const busy = new Set((await this.state.listBusyServices()).map((item) => `${item.projectId}/${item.serviceName}`));
      const active = new Set(await this.state.listActiveDeploymentIds());
      const [allRows, allContainers] = [await this.state.listDeploymentContainers(), await this.runtime.listManagedContainers()];
      const rows = allRows.filter((row) => !this.beingRemoved.has(row.project_id));
      const containers = allContainers.filter((container) => !this.beingRemoved.has(container.projectId));
      const isBusy = (item: { projectId: string; serviceName: string }) => busy.has(`${item.projectId}/${item.serviceName}`);
      const byDeployment = new Map(containers.map((container) => [container.deploymentId, container]));
      const expected = new Map(rows.map((row) => [row.deployment_id, row]));

      for (const row of rows) {
        if (isBusy({ projectId: row.project_id, serviceName: row.service_name })) {
          continue;
        }
        await this.reconcileDeployment(row, byDeployment.get(row.deployment_id), result);
      }

      for (const container of containers) {
        if (expected.has(container.deploymentId) || active.has(container.deploymentId) || isBusy(container)) {
          continue;
        }
        this.logger.info('removing the container of a replaced version', { containerId: container.id, deploymentId: container.deploymentId });
        await this.attempt('could not remove a replaced version', { deploymentId: container.deploymentId }, async () => {
          await this.runtime.stopContainer(container.id);
          await this.runtime.removeContainer(container.id);
          result.removed += 1;
        });
      }

      const running = new Set(rows.filter((row) => row.status === 'running').map((row) => row.project_id));
      if (running.size > 0) {
        await this.attempt('could not read the networks', {}, async () => {
          const networks = await this.networks.readState();
          for (const projectId of running) {
            if (!this.beingRemoved.has(projectId)) {
              await this.attempt('could not repair the network of a project', { projectId }, () => this.networks.ensure(projectId, networks));
            }
          }
        });
      }
    } finally {
      this.running = false;
    }

    await this.ingress.syncRoutes();
    return result;
  }

  /** One project with a problem must not keep the others from being repaired. */
  private async attempt(problem: string, details: Record<string, unknown>, run: () => Promise<unknown>) {
    try {
      await run();
    } catch (error) {
      this.logger.warn(problem, { ...details, message: getErrorMessage(error) });
    }
  }

  /** The rows were read a while ago. In between, a person may have pressed Start or Stop. */
  private async isStillWanted(row: DeploymentContainerRow) {
    return !this.beingStarted.has(row.deployment_id)
      && (await this.state.findDeploymentContainer(row.deployment_id))?.status === row.status;
  }

  private async reconcileDeployment(
    row: DeploymentContainerRow,
    container: ManagedContainerSummary | undefined,
    result: { started: number; stopped: number; lost: number }
  ) {
    await this.attempt('could not reconcile an application', { deploymentId: row.deployment_id }, async () => {
      if (!container) {
        if (row.status === 'running') {
          await this.state.markFailed(
            row.deployment_id,
            'The container of this application was removed outside Vcloudrunner. Deploy it again to bring it back.',
            'CONTAINER_MISSING'
          );
          result.lost += 1;
        }
        return;
      }

      if (container.state === 'paused') {
        // Left behind by a backup that was interrupted, for example by a power cut.
        if (!this.heldByBackup.has(container.id)) {
          this.logger.warn('continuing an application that was left paused', { deploymentId: row.deployment_id });
          await this.runtime.unpauseContainer(container.id);
        }
        return;
      }

      const up = container.state === 'running' || container.state === 'restarting';
      if (row.status === 'running' && !up && await this.isStillWanted(row)) {
        this.logger.info('starting an application that should be running', { deploymentId: row.deployment_id });
        await this.runtime.startExistingContainer(container.id);
        result.started += 1;
      } else if (row.status === 'stopped' && up && await this.isStillWanted(row)) {
        await this.runtime.stopContainer(container.id);
        result.stopped += 1;
      }
    });
  }
}
