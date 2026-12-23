import {
  normalizeProjectServices,
  type HostMetrics,
  type ProjectServiceDefinition,
  type RuntimeAppState,
  type RuntimeSystemState
} from '@vcloudrunner/shared-types';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { deployments, domains, projectMembers, projects } from '../../db/schema.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import { localAppUrl } from '../sources/project-launch.service.js';

interface DeploymentSummary {
  id: string;
  status: string;
  stage: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  errorCode: string | null;
  errorMessage: string | null;
  canRollBack: boolean;
}

export interface OverviewService {
  name: string;
  kind: ProjectServiceDefinition['kind'];
  exposure: ProjectServiceDefinition['exposure'];
  framework: string | null;
  /** The version that is running, or that a person stopped. */
  current: DeploymentSummary | null;
  /** The newest deployment, which may still be in progress or may have failed. */
  latest: DeploymentSummary | null;
  runtime: RuntimeAppState | null;
}

export interface OverviewProject {
  id: string;
  name: string;
  slug: string;
  sourceType: 'folder' | 'git' | 'image';
  sourceLabel: string;
  sourceFolderKnown: boolean;
  visibility: 'local' | 'network' | 'public';
  localHttps: boolean;
  autoDeploy: { enabled: boolean; checkedAt: Date | null; error: string | null };
  addresses: { local: string | null; network: string[]; public: string[] };
  services: OverviewService[];
  createdAt: Date;
}

export interface PlatformOverview {
  host: HostMetrics | null;
  folderHelperConnected: boolean;
  /** Null when the deployment service or Docker does not answer. */
  system: RuntimeSystemState | null;
  projects: OverviewProject[];
}

/** Everything the dashboard shows at a glance, collected with a fixed number of queries. */
export class OverviewServiceReader {
  constructor(
    private readonly db: DbClient,
    private readonly runtime: Pick<WorkerRuntime, 'getOverview'>,
    private readonly agent: Pick<HostAgentService, 'getHostMetrics' | 'isConnected'>
  ) {}

  async read(userId: string, projectId?: string): Promise<PlatformOverview> {
    const [rows, runtime] = await Promise.all([
      this.db
        .selectDistinct({ project: projects })
        .from(projects)
        .leftJoin(projectMembers, eq(projectMembers.projectId, projects.id))
        .where(and(
          or(eq(projects.userId, userId), eq(projectMembers.userId, userId)),
          ...(projectId ? [eq(projects.id, projectId)] : [])
        ))
        .orderBy(desc(projects.createdAt)),
      // The page has to stay useful while a part of the platform is down.
      this.runtime.getOverview().catch(() => null)
    ]);
    const ids = rows.map((row) => row.project.id);
    const [latest, current, hosts] = ids.length === 0 ? [[], [], []] : await Promise.all([
      this.newestPerService(ids, sql`true`),
      this.newestPerService(ids, and(inArray(deployments.status, ['running', 'stopped']), isNotNull(deployments.imageTag))!),
      this.db.select({ projectId: domains.projectId, host: domains.host }).from(domains).where(inArray(domains.projectId, ids))
    ]);

    const host = this.agent.getHostMetrics();
    const key = (id: string, service: string) => `${id}/${service}`;
    const latestByService = new Map(latest.map((row) => [key(row.projectId, row.serviceName), row]));
    const currentByService = new Map(current.map((row) => [key(row.projectId, row.serviceName), row]));
    const states = new Map((runtime?.apps ?? []).map((app) => [app.deploymentId, app]));

    return {
      host,
      folderHelperConnected: this.agent.isConnected(),
      system: runtime?.system ?? null,
      projects: rows.map(({ project }) => {
        const services = normalizeProjectServices(project.services);
        const isWeb = services.some((service) => service.exposure === 'public' && service.kind === 'web');

        return {
          id: project.id,
          name: project.name,
          slug: project.slug,
          sourceType: project.sourceType,
          sourceLabel: project.sourceType === 'folder' ? project.sourceFolderPath ?? ''
            : project.sourceType === 'image' ? project.sourceImage ?? ''
              : project.gitRepositoryUrl ?? '',
          sourceFolderKnown: project.sourceFolderId !== null,
          visibility: project.visibility,
          localHttps: project.localHttps,
          autoDeploy: { enabled: project.autoDeploy, checkedAt: project.autoDeployCheckedAt, error: project.autoDeployError },
          addresses: {
            local: isWeb ? localAppUrl(project.slug, project.localHttps) : null,
            network: isWeb && project.visibility === 'network' && project.networkPort !== null
              ? (host?.lanAddresses ?? []).map((address) => `http://${address}:${project.networkPort}`)
              : [],
            public: isWeb && project.visibility === 'public'
              ? hosts.filter((row) => row.projectId === project.id && !row.host.endsWith(`.${env.PLATFORM_DOMAIN}`)).map((row) => `https://${row.host}`)
              : []
          },
          services: services.map((service) => {
            const live = currentByService.get(key(project.id, service.name));
            const newest = latestByService.get(key(project.id, service.name));
            return {
              name: service.name,
              kind: service.kind,
              exposure: service.exposure,
              framework: service.build?.framework ?? null,
              current: live ? this.summary(live) : null,
              latest: newest ? this.summary(newest) : null,
              runtime: live ? states.get(live.id) ?? null : null
            };
          }),
          createdAt: project.createdAt
        };
      })
    };
  }

  private newestPerService(projectIds: string[], condition: ReturnType<typeof sql>) {
    return this.db
      .selectDistinctOn([deployments.projectId, deployments.serviceName])
      .from(deployments)
      .where(and(inArray(deployments.projectId, projectIds), condition))
      .orderBy(deployments.projectId, deployments.serviceName, desc(deployments.createdAt));
  }

  private summary(row: typeof deployments.$inferSelect): DeploymentSummary {
    return {
      id: row.id,
      status: row.status,
      stage: row.stage,
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      errorCode: row.errorCode,
      errorMessage: row.errorMessage,
      canRollBack: row.status === 'superseded' && row.imageTag !== null
    };
  }
}
