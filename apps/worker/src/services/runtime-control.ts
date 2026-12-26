import type Docker from 'dockerode';
import type { ContainerRunState, RuntimeAppState, RuntimeOverview } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { readDockerDisk } from './disk-space.js';
import type { AccessStateReader } from './access-state.js';
import type { AppNetworks } from './app-networks.js';
import type { DeploymentContainerRow } from './deployment-state.repository.js';
import type { IngressManager } from './ingress/ingress-manager.js';
import { ReadinessError, type ReadinessProbe } from './readiness-probe.js';
import type { ContainerDetails, ContainerRuntimeManager } from './runtime/container-runtime-manager.js';

const STOP_SECONDS = 30;
const OVERVIEW_CACHE_MS = 3_000;
const STARTING_GRACE_MS = 15_000;
const MAX_LOG_LINES = 2_000;

export class RuntimeControlError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 409) {
    super(message);
    this.name = 'RuntimeControlError';
  }
}

interface ControlState {
  findDeploymentContainer(deploymentId: string): Promise<DeploymentContainerRow | null>;
  listDeploymentContainers(): Promise<DeploymentContainerRow[]>;
  listBusyServices(): Promise<Array<{ projectId: string; serviceName: string }>>;
  markStatusRunning(deploymentId: string): Promise<void>;
  markStatusStopped(deploymentId: string): Promise<void>;
}

interface CpuSample {
  total: number;
  system: number;
}

function runState(details: ContainerDetails | null): ContainerRunState {
  if (!details) return 'missing';
  if (details.restarting) return 'restarting';
  if (!details.running) return 'stopped';
  if (details.health === 'unhealthy') return 'unhealthy';
  if (details.health === 'starting') return 'starting';
  // A container that keeps crashing is briefly "running" after each restart.
  const upFor = details.startedAt ? Date.now() - Date.parse(details.startedAt) : Number.POSITIVE_INFINITY;
  return details.restartCount > 0 && upFor < STARTING_GRACE_MS ? 'restarting' : 'running';
}

/**
 * Start, stop, logs and measurements of hosted applications. Callers name a deployment, never a
 * container, so nothing outside this platform can be reached through it.
 */
export class RuntimeControl {
  private overview: { at: number; value: Promise<RuntimeOverview> } | null = null;
  private readonly samples = new Map<string, CpuSample>();
  private readonly historySamples = new Map<string, CpuSample>();
  private readonly startingDeployments = new Set<string>();

  /** Deployments that a person is starting right now. They are recorded as stopped until they answer. */
  readonly starting: ReadonlySet<string> = this.startingDeployments;

  constructor(
    private readonly state: ControlState,
    private readonly runtime: ContainerRuntimeManager,
    private readonly networks: AppNetworks,
    private readonly readiness: Pick<ReadinessProbe, 'waitUntilReady'>,
    private readonly ingress: IngressManager,
    private readonly docker: Docker,
    private readonly access: Pick<AccessStateReader, 'read'>
  ) {}

  private async requireContainer(deploymentId: string) {
    const row = await this.state.findDeploymentContainer(deploymentId);
    const details = row ? await this.runtime.inspectContainer(row.container_id) : null;
    if (!row || !details) {
      throw new RuntimeControlError('APP_NOT_AVAILABLE', 'This version is not on this computer any more. Deploy it again.', 404);
    }
    return { row, details };
  }

  private async assertNotDeploying(row: DeploymentContainerRow) {
    const busy = await this.state.listBusyServices();
    if (busy.some((item) => item.projectId === row.project_id && item.serviceName === row.service_name)) {
      throw new RuntimeControlError('DEPLOYMENT_IN_PROGRESS', 'A deployment is in progress. Wait until it has finished, or cancel it first.');
    }
  }

  async stop(deploymentId: string) {
    const { row, details } = await this.requireContainer(deploymentId);
    await this.assertNotDeploying(row);
    // Recorded first, so the reconciler never restarts an application that is being stopped.
    await this.state.markStatusStopped(deploymentId);
    this.overview = null;
    await this.ingress.syncRoutes();
    await this.runtime.stopContainer(details.id, STOP_SECONDS);
  }

  async start(deploymentId: string) {
    const { row, details } = await this.requireContainer(deploymentId);
    await this.assertNotDeploying(row);
    if (row.status !== 'running' && row.status !== 'stopped') {
      throw new RuntimeControlError('NOT_CURRENT_VERSION', 'Only the current version can be started. Use rollback for an older one.');
    }

    this.startingDeployments.add(deploymentId);
    try {
      await this.networks.ensure(row.project_id);
      await this.runtime.startExistingContainer(details.id);
      await this.confirmReady(row, details);
      await this.state.markStatusRunning(deploymentId);
    } finally {
      this.startingDeployments.delete(deploymentId);
    }
    this.overview = null;
    await this.ingress.syncRoutes();
  }

  async restart(deploymentId: string) {
    const { row, details } = await this.requireContainer(deploymentId);
    await this.assertNotDeploying(row);
    if (row.status !== 'running') {
      return this.start(deploymentId);
    }
    await this.runtime.restartContainer(details.id, STOP_SECONDS);
    this.overview = null;
    await this.confirmReady(row, details);
  }

  private async confirmReady(row: DeploymentContainerRow, details: ContainerDetails) {
    try {
      await this.readiness.waitUntilReady({
        containerId: details.id,
        containerName: details.name,
        port: (row.service_kind ?? 'web') === 'web' ? row.internal_port : null,
        timeoutMs: env.DEPLOYMENT_READY_TIMEOUT_MS
      });
    } catch (error) {
      if (error instanceof ReadinessError) {
        throw new RuntimeControlError('APP_NOT_READY', error.message);
      }
      throw error;
    }
  }

  async logs(deploymentId: string, options: { tail: number; since?: number }) {
    const { details } = await this.requireContainer(deploymentId);
    const text = await this.runtime.readLogs(details.id, {
      tail: Math.min(Math.max(1, options.tail), MAX_LOG_LINES),
      ...(options.since ? { since: options.since } : {})
    });

    return text.split('\n').filter((line) => line.length > 0).map((line) => {
      const separator = line.indexOf(' ');
      return { timestamp: line.slice(0, separator), message: line.slice(separator + 1).slice(0, 10_000) };
    });
  }

  /** Measured on request and cached briefly, so nothing is polled while nobody looks. */
  getOverview(): Promise<RuntimeOverview> {
    if (this.overview && Date.now() - this.overview.at < OVERVIEW_CACHE_MS) {
      return this.overview.value;
    }

    const value = this.measure();
    this.overview = { at: Date.now(), value };
    value.catch(() => { this.overview = null; });
    return value;
  }

  private async measure(): Promise<RuntimeOverview> {
    const [rows, info] = [await this.state.listDeploymentContainers(), await this.docker.info() as {
      ServerVersion: string; NCPU: number; MemTotal: number; OperatingSystem: string;
    }];

    const apps = await Promise.all(rows.map(async (row): Promise<RuntimeAppState> => {
      const details = await this.runtime.inspectContainer(row.container_id);
      const state = runState(details);
      const usage = details?.running ? await this.usage(details.id) : null;

      return {
        deploymentId: row.deployment_id,
        projectId: row.project_id,
        serviceName: row.service_name,
        state,
        restartCount: details?.restartCount ?? 0,
        startedAt: details?.running ? details.startedAt : null,
        exitCode: details?.exitCode ?? null,
        outOfMemory: details?.outOfMemory ?? false,
        cpuPercent: usage?.cpuPercent ?? null,
        memoryBytes: usage?.memoryBytes ?? null,
        memoryLimitBytes: details?.memoryLimitBytes ?? null
      };
    }));

    const [disk, access] = await Promise.all([readDockerDisk(), this.access.read()]);

    return {
      system: {
        docker: { version: info.ServerVersion, cpus: info.NCPU, memoryBytes: info.MemTotal, operatingSystem: info.OperatingSystem },
        apps: {
          cpuPercent: apps.reduce((sum, app) => sum + (app.cpuPercent ?? 0), 0),
          memoryBytes: apps.reduce((sum, app) => sum + (app.memoryBytes ?? 0), 0)
        },
        disk,
        access,
        sampledAt: new Date().toISOString()
      },
      apps
    };
  }

  /** Totals per project. Has its own reference points, so opening the dashboard does not skew it. */
  async sampleProjects() {
    const totals = new Map<string, { projectId: string; cpuPercent: number | null; memoryBytes: number }>();
    for (const row of await this.state.listDeploymentContainers()) {
      const usage = row.status === 'running' ? await this.usage(row.container_id, this.historySamples) : null;
      if (usage) {
        const total = totals.get(row.project_id) ?? { projectId: row.project_id, cpuPercent: null, memoryBytes: 0 };
        total.memoryBytes += usage.memoryBytes;
        total.cpuPercent = usage.cpuPercent === null ? total.cpuPercent : (total.cpuPercent ?? 0) + usage.cpuPercent;
        totals.set(row.project_id, total);
      }
    }
    return [...totals.values()];
  }

  /** CPU use since the previous measurement, as a share of all processors Docker may use. */
  private async usage(containerId: string, samples = this.samples) {
    try {
      const stats = await this.docker.getContainer(containerId).stats({ stream: false, 'one-shot': true });
      const sample = { total: stats.cpu_stats.cpu_usage.total_usage, system: stats.cpu_stats.system_cpu_usage };
      const previous = samples.get(containerId);
      samples.set(containerId, sample);
      if (samples.size > 500) {
        samples.clear();
      }

      // The page cache is given back when needed, so it is not counted as used.
      const cache = (stats.memory_stats.stats as Record<string, number> | undefined)?.inactive_file ?? 0;
      const elapsed = previous ? sample.system - previous.system : 0;

      return {
        cpuPercent: previous && elapsed > 0 ? Math.max(0, ((sample.total - previous.total) / elapsed) * 100) : null,
        memoryBytes: Math.max(0, (stats.memory_stats.usage ?? 0) - cache)
      };
    } catch {
      return null;
    }
  }
}
