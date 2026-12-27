import type { DeploymentStage } from '@vcloudrunner/shared-types';
import { deriveAccessToken } from '@vcloudrunner/shared-types/sealed';

import { env } from '../config/env.js';
import { upstreamFor, type AppRoute } from './ingress/caddy-config.js';

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
}

interface QueryClient {
  query: (text: string, params?: unknown[]) => Promise<QueryResult>;
}

export interface Queryable extends QueryClient {
  /** Present on a pool. A transaction must stay on one connection. */
  connect?: () => Promise<QueryClient & { release: () => void }>;
}

export interface SuccessInput {
  deploymentId: string;
  containerId: string;
  imageTag: string;
  internalPort: number;
  runtimeUrl: string | null;
  projectId: string;
  projectSlug: string;
  routeHosts?: string[];
}

interface DeploymentControlRow {
  status: string;
  metadata: unknown;
}

interface StuckDeploymentRow {
  id: string;
  status: string;
}

export interface DeploymentContainerRow {
  deployment_id: string;
  project_id: string;
  service_name: string;
  status: 'running' | 'stopped' | string;
  container_id: string;
  internal_port: number;
  service_kind: string | null;
}

interface AppRouteRow {
  id: string;
  name: string;
  slug: string;
  visibility: AppRoute['visibility'];
  network_port: number | null;
  local_https: boolean;
  access_password_hash: string | null;
  hosts: string[];
  container_id: string | null;
  internal_port: number | null;
}

export class DeploymentStateRepository {
  private readonly pool: Queryable;

  constructor(pool: Queryable) {
    this.pool = pool;
  }

  async markBuilding(deploymentId: string) {
    await this.pool.query(
      `update deployments
       set status = 'building', started_at = now(), updated_at = now()
       where id = $1`,
      [deploymentId]
    );
  }

  /** Makes a deployment the live one and marks the version it replaces as superseded. */
  async markRunning(input: SuccessInput) {
    await this.transaction(async (client) => {
      await client.query(
        `update deployments previous
         set status = 'superseded', runtime_url = null, finished_at = now(), updated_at = now()
         from deployments current
         where current.id = $1
           and previous.id <> current.id
           and previous.project_id = current.project_id
           and previous.service_name = current.service_name
           and previous.status in ('running', 'stopped')`,
        [input.deploymentId]
      );
      await client.query(
        `update deployments
         set status = 'running', stage = 'ready', runtime_url = $2, image_tag = $3,
             error_code = null, error_message = null, finished_at = null, updated_at = now()
         where id = $1`,
        [input.deploymentId, input.runtimeUrl, input.imageTag]
      );
      await client.query(
        `insert into containers (deployment_id, container_id, image, internal_port, host_port, is_healthy)
         values ($1, $2, $3, $4, null, true)
         on conflict (deployment_id) do update
         set container_id = excluded.container_id,
             image = excluded.image,
             internal_port = excluded.internal_port,
             is_healthy = true,
             updated_at = now()`,
        [input.deploymentId, input.containerId, input.imageTag, input.internalPort]
      );

      for (const host of input.routeHosts ?? []) {
        await client.query(
          `insert into domains (project_id, deployment_id, host, target_port)
           values ($1, $2, $3, $4)
           on conflict (host) do update
           set deployment_id = excluded.deployment_id,
               target_port = excluded.target_port,
               updated_at = now()
           where domains.project_id = excluded.project_id`,
          [input.projectId, input.deploymentId, host, input.internalPort]
        );
      }
    });
  }

  /**
   * Retires services that were removed from the configuration, or renamed there. Their containers are
   * removed by the next check, and their images by the daily cleaning.
   */
  async retireRemovedServices(projectId: string) {
    const result = await this.pool.query(
      `update deployments d
       set status = case when d.status in ('running', 'stopped') then 'superseded'::deployment_status else d.status end,
           runtime_url = null, image_tag = null, updated_at = now()
       from projects p
       where p.id = $1 and d.project_id = p.id
         and d.status not in ('queued', 'building')
         and (d.status in ('running', 'stopped') or d.image_tag is not null)
         and jsonb_array_length(p.services) > 0
         and not exists (select 1 from jsonb_array_elements(p.services) service where service->>'name' = d.service_name)
       returning d.service_name`,
      [projectId]
    );
    return [...new Set(result.rows.map((row) => String(row.service_name)))];
  }

  async markStage(deploymentId: string, stage: DeploymentStage) {
    await this.pool.query(
      'update deployments set stage = $2, updated_at = now() where id = $1',
      [deploymentId, stage]
    );
  }

  async markStatusFailed(deploymentId: string, failure: { code: string; message: string }) {
    await this.pool.query(
      `update deployments
       set status = 'failed', runtime_url = null, error_code = $2, error_message = $3,
           finished_at = now(), updated_at = now()
       where id = $1`,
      [deploymentId, failure.code, failure.message.slice(0, 4000)]
    );
  }

  async markStatusStopped(deploymentId: string) {
    await this.pool.query(
      `update deployments
       set status = 'stopped', finished_at = now(), updated_at = now()
       where id = $1`,
      [deploymentId]
    );
  }

  async markStatusRunning(deploymentId: string) {
    await this.pool.query(
      `update deployments
       set status = 'running', finished_at = null, updated_at = now()
       where id = $1`,
      [deploymentId]
    );
  }

  async insertLog(input: { deploymentId: string; level: string; message: string }) {
    await this.pool.query(
      `insert into deployment_logs (deployment_id, level, message)
       values ($1, $2, $3)`,
      [input.deploymentId, input.level, input.message.slice(0, 10000)]
    );
  }

  async insertLogs(deploymentId: string, lines: Array<{ level: string; message: string }>) {
    if (lines.length === 0) {
      return;
    }

    // clock_timestamp keeps the order of lines that are written together.
    await this.pool.query(
      `insert into deployment_logs (deployment_id, level, message, timestamp)
       select $1, line.level, line.message, clock_timestamp() + (line.position * interval '1 microsecond')
       from unnest($2::text[], $3::text[]) with ordinality as line(level, message, position)`,
      [deploymentId, lines.map((line) => line.level), lines.map((line) => line.message.slice(0, 10000))]
    );
  }

  async enforceRetentionForDeployment(deploymentId: string) {
    await this.pool.query(
      `delete from deployment_logs
       where deployment_id = $1
         and id in (
           select id
           from deployment_logs
           where deployment_id = $1
           order by timestamp desc, id desc
           offset $2
         )`,
      [deploymentId, env.DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT]
    );
  }

  /** Null when the deployment does not exist any more. */
  async getStatus(deploymentId: string): Promise<string | null> {
    return (await this.listColumn('select status as value from deployments where id = $1', [deploymentId]))[0] ?? null;
  }

  async isCancellationRequested(deploymentId: string) {
    const result = await this.pool.query(
      `select status, metadata
       from deployments
       where id = $1
       limit 1`,
      [deploymentId]
    );

    const row = result.rows[0] as unknown as DeploymentControlRow | undefined;
    if (!row) {
      return false;
    }

    if (row.status === 'stopped') {
      return true;
    }

    const metadata = this.normalizeMetadata(row.metadata);
    const cancellation = metadata.cancellation;
    if (!cancellation || typeof cancellation !== 'object' || Array.isArray(cancellation)) {
      return false;
    }

    const requestedAt = (cancellation as Record<string, unknown>).requestedAt;
    return typeof requestedAt === 'string' && requestedAt.length > 0;
  }

  async pruneLogsByRetentionWindow() {
    await this.pool.query(
      `delete from deployment_logs
       where timestamp < now() - ($1::int * interval '1 day')`,
      [env.DEPLOYMENT_LOG_RETENTION_DAYS]
    );
  }

  async listStuckDeployments() {
    const result = await this.pool.query(
      `select id, status
       from deployments
       where (
         status = 'queued'
         and created_at < now() - ($1::int * interval '1 minute')
       )
       or (
         status = 'building'
         and coalesce(started_at, created_at) < now() - ($2::int * interval '1 minute')
       )
       order by created_at asc
       limit 25`,
      [
        env.DEPLOYMENT_STUCK_QUEUED_MAX_AGE_MINUTES,
        env.DEPLOYMENT_STUCK_BUILDING_MAX_AGE_MINUTES
      ]
    );

    return result.rows as unknown as StuckDeploymentRow[];
  }

  /** Deployments that own a container, with the state a person asked for. */
  async listDeploymentContainers() {
    const result = await this.pool.query(
      `select d.id as deployment_id, d.project_id, d.service_name, d.status, c.container_id, c.internal_port,
              d.metadata->'service'->>'kind' as service_kind
       from deployments d
       join containers c on c.deployment_id = d.id
       where d.status in ('running', 'stopped')`
    );

    return result.rows as unknown as DeploymentContainerRow[];
  }

  async findDeploymentContainer(deploymentId: string) {
    const rows = await this.pool.query(
      `select d.id as deployment_id, d.project_id, d.service_name, d.status, c.container_id, c.internal_port,
              d.metadata->'service'->>'kind' as service_kind
       from deployments d
       join containers c on c.deployment_id = d.id
       where d.id = $1`,
      [deploymentId]
    );

    return (rows.rows[0] ?? null) as unknown as DeploymentContainerRow | null;
  }

  async listActiveDeploymentIds() {
    const result = await this.pool.query(`select id from deployments where status in ('queued', 'building')`);
    return result.rows.map((row) => String(row.id));
  }

  private async listColumn(query: string, params: unknown[] = []) {
    const result = await this.pool.query(query, params);
    return result.rows.map((row) => String(row.value));
  }

  listProjectIds() {
    return this.listColumn('select id as value from projects');
  }

  listStoredImages() {
    return this.listColumn('select distinct image_tag as value from deployments where image_tag is not null');
  }

  listProjectImages(projectId: string) {
    return this.listColumn('select distinct image_tag as value from deployments where project_id = $1 and image_tag is not null', [projectId]);
  }

  listSnapshotIds() {
    return this.listColumn('select id as value from source_snapshots');
  }

  async usesPlatformDatabase(projectId: string) {
    return (await this.listColumn(`select id as value from project_databases where project_id = $1 and connection_host = 'postgres' limit 1`, [projectId])).length > 0;
  }

  /** Projects whose applications may use devices at home. */
  listProjectsThatReachHome() {
    return this.listColumn('select id as value from projects where reaches_home');
  }

  async addResourceSamples(samples: Array<{ projectId: string; cpuPercent: number | null; memoryBytes: number }>, keepDays: number) {
    await this.pool.query(
      `insert into resource_samples (project_id, cpu_percent, memory_bytes)
       select sample.project_id, sample.cpu_percent, sample.memory_bytes
       from unnest($1::uuid[], $2::real[], $3::bigint[]) as sample(project_id, cpu_percent, memory_bytes)
       join projects on projects.id = sample.project_id`,
      [samples.map((sample) => sample.projectId), samples.map((sample) => sample.cpuPercent), samples.map((sample) => Math.round(sample.memoryBytes))]
    );
    await this.pool.query(`delete from resource_samples where sampled_at < now() - ($1::int * interval '1 day')`, [keepDays]);
  }

  async listBusyServices() {
    const result = await this.pool.query(
      `select distinct project_id, service_name from deployments where status = 'building'`
    );
    return result.rows.map((row) => ({ projectId: String(row.project_id), serviceName: String(row.service_name) }));
  }

  /** What the proxy should serve, one row per project that has ever had a public service running. */
  async listAppRoutes(): Promise<AppRoute[]> {
    const result = await this.pool.query(
      `select p.id, p.name, p.slug, p.visibility, p.network_port, p.local_https, p.access_password_hash,
              coalesce(hosts.hosts, array[]::text[]) as hosts,
              live.container_id, live.internal_port
       from projects p
       left join lateral (
         select array_agg(dom.host::text order by dom.host) as hosts
         from domains dom
         where dom.project_id = p.id
       ) hosts on true
       left join lateral (
         select c.container_id, c.internal_port
         from deployments d
         join containers c on c.deployment_id = d.id
         where d.project_id = p.id
           and d.status = 'running'
           and coalesce(d.metadata->'service'->>'exposure', 'public') = 'public'
           and coalesce(d.metadata->'service'->>'kind', 'web') = 'web'
         order by d.created_at desc
         limit 1
       ) live on true
       order by p.slug`
    );

    return (result.rows as unknown as AppRouteRow[]).map((row) => {
      const localSuffix = `.${env.PLATFORM_DOMAIN}`;
      const defaultHost = `${row.slug}${localSuffix}`;

      return {
        projectId: row.id,
        name: row.name,
        localHosts: [...new Set([defaultHost, ...row.hosts.filter((host) => host.endsWith(localSuffix))])],
        publicHosts: row.hosts.filter((host) => !host.endsWith(localSuffix)),
        visibility: row.visibility,
        networkPort: row.network_port,
        localHttps: row.local_https,
        accessToken: row.access_password_hash ? deriveAccessToken(env.ENCRYPTION_KEY, row.id, row.access_password_hash) : null,
        upstream: row.container_id && row.internal_port ? upstreamFor(row.container_id, row.internal_port) : null
      };
    });
  }

  /** Keeps the last messages of a replaced version, and of the two before it. */
  async saveLogs(deploymentId: string, content: string) {
    await this.pool.query(
      `insert into saved_logs (deployment_id, content) values ($1, $2) on conflict (deployment_id) do update set content = excluded.content, saved_at = now()`,
      [deploymentId, content]
    );
    await this.pool.query(
      `delete from saved_logs where deployment_id in (
         select older.id from deployments older
         join deployments this on this.id = $1 and this.project_id = older.project_id and this.service_name = older.service_name
         join saved_logs saved on saved.deployment_id = older.id
         order by saved.saved_at desc offset 3)`,
      [deploymentId]
    );
  }

  /** Images of older versions that are no longer needed for a rollback. */
  async listExpiredImages(projectId: string, serviceName: string, versionsToKeep: number) {
    const result = await this.pool.query(
      `select id, image_tag
       from deployments
       where project_id = $1 and service_name = $2 and image_tag is not null
         and status in ('superseded', 'failed')
       order by created_at desc
       offset $3`,
      [projectId, serviceName, versionsToKeep]
    );

    return result.rows as unknown as Array<{ id: string; image_tag: string }>;
  }

  /** Deletes the records of folder copies that no kept version needs, and returns their ids. */
  async takeExpiredSnapshots(projectId: string, snapshotsToKeep: number) {
    const result = await this.pool.query(
      `delete from source_snapshots
       where id in (
         select snapshot.id
         from source_snapshots snapshot
         where snapshot.project_id = $1
           and not exists (
             select 1 from deployments d
             where d.source_snapshot_id = snapshot.id and d.status in ('queued', 'building', 'running', 'stopped')
           )
         order by snapshot.created_at desc
         offset $2
       )
       returning id`,
      [projectId, snapshotsToKeep]
    );

    return result.rows.map((row) => String(row.id));
  }

  async forgetImage(imageTag: string) {
    await this.pool.query('update deployments set image_tag = null, updated_at = now() where image_tag = $1', [imageTag]);
  }

  async isImageInUse(imageTag: string) {
    const result = await this.pool.query(
      `select 1 from deployments where image_tag = $1 and status in ('running', 'stopped', 'queued', 'building') limit 1`,
      [imageTag]
    );
    return result.rows.length > 0;
  }

  private async transaction(run: (client: QueryClient) => Promise<void>) {
    const connection = await this.pool.connect?.();
    const client = connection ?? this.pool;

    try {
      await client.query('begin');
      try {
        await run(client);
        await client.query('commit');
      } catch (error) {
        try {
          await client.query('rollback');
        } catch (rollbackError) {
          throw new Error(`${getErrorMessage(error)} (rollback failed: ${getErrorMessage(rollbackError)})`);
        }
        throw error;
      }
    } finally {
      connection?.release();
    }
  }

  private normalizeMetadata(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return value as Record<string, unknown>;
  }
}
