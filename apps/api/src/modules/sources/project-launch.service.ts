import { randomBytes } from 'node:crypto';

import {
  REDIS_PORT,
  REDIS_SERVICE_NAME,
  buildProjectServiceInternalHostname,
  createRedisService,
  normalizeProjectServices,
  type ProjectServiceDefinition,
  type ProjectVisibility
} from '@vcloudrunner/shared-types';
import { and, eq, isNotNull, like, or } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { projects } from '../../db/schema.js';
import { FolderImportNotReadyError, NoNetworkPortAvailableError, ProjectDatabaseNotCreatedError, ProjectNotFoundError, RedisAlreadyExistsError } from '../../server/domain-errors.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import { hashPassword } from '../auth/password-utils.js';
import type { ScheduledRequestInput } from '../automation/automation.service.js';
import type { EnvironmentService } from '../environment/environment.service.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { FolderImportsService } from './folder-imports.service.js';

const RESERVED_SLUGS = new Set(['api', 'www', 'localhost', 'dashboard', 'admin']);

export type LaunchSetting =
  | { key: string; from: 'value'; value: string }
  /** A new random secret. */
  | { key: string; from: 'generated' }
  /** The value in the project folder's own settings file. */
  | { key: string; from: 'folder' }
  /** The address this application gets on this computer. */
  | { key: string; from: 'app-url' };

export interface LaunchInput {
  userId: string;
  name: string;
  source:
    | { type: 'folder'; importId: string }
    | { type: 'git'; repositoryUrl: string; branch: string; githubInstallationId?: number }
    | { type: 'image'; image: string };
  services: ProjectServiceDefinition[];
  settings: LaunchSetting[];
  databases: Array<{ name: string; envKey: string; serviceNames: string[]; verifyTls?: boolean }>;
  /** Adds a Redis server for this project and stores its address in this setting. */
  redis?: { envKey: string };
  /** Tasks that the previous hosting service ran. */
  schedules?: ScheduledRequestInput[];
  /** For applications that insist on a secure connection. */
  localHttps?: boolean;
  correlationId: string;
}

export function createSlug(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ø/gi, 'o').replace(/æ/gi, 'ae').replace(/ß/g, 'ss').replace(/ł/gi, 'l')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

  return slug.length >= 3 && !RESERVED_SLUGS.has(slug) ? slug : `app-${slug}`.replace(/-+$/, '');
}

export function localAppUrl(slug: string, https = false) {
  const port = https ? env.APPS_PUBLIC_HTTPS_PORT : env.APPS_PUBLIC_PORT;
  return `${https ? 'https' : 'http'}://${slug}.${env.PLATFORM_DOMAIN}${port === (https ? 443 : 80) ? '' : `:${port}`}`;
}

export function redisUrl(slug: string) {
  return `redis://${buildProjectServiceInternalHostname(slug, REDIS_SERVICE_NAME)}:${REDIS_PORT}`;
}

/** Creates a project with everything it needs and starts its first deployment. */
export class ProjectLaunchService {
  constructor(
    private readonly db: DbClient,
    private readonly projectsService: Pick<ProjectsService, 'createProject' | 'removeProject'>,
    private readonly environmentService: Pick<EnvironmentService, 'upsert' | 'list'>,
    private readonly databasesService: Pick<ProjectDatabasesService, 'createProjectDatabase'>,
    private readonly deploymentsService: Pick<DeploymentsService, 'deployAllServices' | 'listDeployments'>,
    private readonly folderImports: Pick<FolderImportsService, 'requireOwned' | 'readEnvironment' | 'attachToProject'>,
    private readonly runtime: Pick<WorkerRuntime, 'syncRoutes' | 'analyzeRepository'>,
    private readonly createSchedule: (projectId: string, input: ScheduledRequestInput) => Promise<unknown> = async () => undefined,
    private readonly readAccessToken: (installationId: number | null) => Promise<string | null> = async () => null
  ) {}

  /** What a repository contains, before a project exists for it. */
  async analyzeRepository(input: { repositoryUrl: string; branch: string; githubInstallationId?: number }) {
    const accessToken = await this.readAccessToken(input.githubInstallationId ?? null);
    return this.runtime.analyzeRepository({ repositoryUrl: input.repositoryUrl, branch: input.branch, ...(accessToken ? { accessToken } : {}) });
  }

  async launch(input: LaunchInput) {
    const folder = input.source.type === 'folder'
      ? await this.folderImports.requireOwned(input.userId, input.source.importId)
      : null;
    if (folder && (folder.status !== 'ready' || folder.projectId)) {
      throw new FolderImportNotReadyError();
    }

    const slug = await this.findFreeSlug(createSlug(input.name));
    const project = await this.projectsService.createProject({
      userId: input.userId,
      name: input.name,
      slug,
      // First, so it already runs when the application looks for it.
      services: input.redis ? [createRedisService(), ...input.services] : input.services,
      sourceType: input.source.type,
      localHttps: input.localHttps ?? false,
      ...(folder ? { sourceFolderId: folder.folderId, sourceFolderPath: folder.folderPath } : {}),
      ...(input.source.type === 'git'
        ? {
            gitRepositoryUrl: input.source.repositoryUrl,
            defaultBranch: input.source.branch,
            ...(input.source.githubInstallationId ? { githubInstallationId: input.source.githubInstallationId } : {})
          }
        : {}),
      ...(input.source.type === 'image' ? { sourceImage: input.source.image } : {})
    });

    let deployments: Awaited<ReturnType<DeploymentsService['deployAllServices']>> = [];
    try {
      const folderValues = folder ? this.folderImports.readEnvironment(folder) : {};
      for (const setting of input.settings) {
        const value = setting.from === 'value' ? setting.value
          : setting.from === 'generated' ? randomBytes(32).toString('hex')
            : setting.from === 'app-url' ? localAppUrl(slug, input.localHttps)
              : folderValues[setting.key];
        if (value !== undefined) {
          await this.environmentService.upsert(project.id, setting.key, value);
        }
      }
      if (input.redis) {
        await this.environmentService.upsert(project.id, input.redis.envKey, redisUrl(slug));
      }
      for (const database of input.databases) {
        const created = await this.databasesService.createProjectDatabase({ projectId: project.id, ...database });
        if (created.status !== 'ready') {
          // The application would only crash without it, and with a message about something else.
          throw new ProjectDatabaseNotCreatedError(created.statusDetail);
        }
      }
      for (const schedule of input.schedules ?? []) {
        await this.createSchedule(project.id, schedule);
      }
      deployments = await this.deploymentsService.deployAllServices({
        projectId: project.id,
        correlationId: input.correlationId,
        ...(folder ? { sourceSnapshotId: folder.id } : {})
      });
    } catch (error) {
      // When a part of it is on its way already, the project page shows what works and what does not.
      const started = await this.deploymentsService.listDeployments(project.id).catch(() => []);
      if (!started.some((deployment) => deployment.status === 'queued' || deployment.status === 'building')) {
        // A half-configured project would only confuse, so everything created here is removed again. The
        // copy of the folder stays, so that a second try does not have to choose it again.
        await this.projectsService.removeProject({ projectId: project.id, deleteData: true }).catch(() => undefined);
        throw error;
      }
    }

    if (folder) {
      await this.folderImports.attachToProject(folder.id, project.id);
    }

    return { project, deployments };
  }

  /** Gives an existing project a Redis server. The application uses it from its next start on. */
  async addRedis(input: { projectId: string; envKey: string; correlationId: string }) {
    const project = await this.db.query.projects.findFirst({ where: eq(projects.id, input.projectId) });
    if (!project) {
      throw new ProjectNotFoundError();
    }
    const services = normalizeProjectServices(project.services);
    if (services.some((service) => service.name === REDIS_SERVICE_NAME)) {
      throw new RedisAlreadyExistsError();
    }
    await this.db.update(projects).set({ services: [createRedisService(), ...services], updatedAt: new Date() }).where(eq(projects.id, project.id));
    await this.environmentService.upsert(project.id, input.envKey, redisUrl(project.slug));
    return this.deploymentsService.deployAllServices({ projectId: project.id, correlationId: input.correlationId });
  }

  /** Chooses who can open an application. Home-network access uses one port per application. */
  async setVisibility(projectId: string, visibility: ProjectVisibility) {
    const updated = await this.db.transaction(async (tx) => {
      const project = await tx.query.projects.findFirst({ where: eq(projects.id, projectId) });
      if (!project) {
        throw new ProjectNotFoundError();
      }

      let networkPort = project.networkPort;
      if (visibility === 'network' && networkPort === null) {
        const used = await tx.select({ port: projects.networkPort }).from(projects).where(isNotNull(projects.networkPort)).for('update');
        const taken = new Set(used.map((row) => row.port));
        for (let port = env.APP_NETWORK_PORT_START; port <= env.APP_NETWORK_PORT_END && networkPort === null; port += 1) {
          networkPort = taken.has(port) ? null : port;
        }
        if (networkPort === null) {
          throw new NoNetworkPortAvailableError();
        }
      }

      const [record] = await tx.update(projects)
        // The port is kept while an application is private, so bookmarks work again later.
        .set({ visibility, networkPort, updatedAt: new Date() })
        .where(eq(projects.id, projectId))
        .returning();
      return record!;
    });

    await this.runtime.syncRoutes();
    return updated;
  }

  /** Visitors from other devices need this password. A new one signs everybody out. */
  async setAccessPassword(projectId: string, password: string | null) {
    const updated = await this.db.update(projects)
      .set({ accessPasswordHash: password === null ? null : await hashPassword(password), updatedAt: new Date() })
      .where(eq(projects.id, projectId)).returning({ id: projects.id });
    if (updated.length === 0) {
      throw new ProjectNotFoundError();
    }
    await this.runtime.syncRoutes();
  }

  /** Lets an application use devices in the home network and programs on this computer, or keeps it away from them. */
  async setReachesHome(projectId: string, allowed: boolean) {
    const updated = await this.db.update(projects).set({ reachesHome: allowed, updatedAt: new Date() }).where(eq(projects.id, projectId)).returning({ id: projects.id });
    if (updated.length === 0) {
      throw new ProjectNotFoundError();
    }
    await this.runtime.syncRoutes();
  }

  /** Switches between http and https on this computer, including settings that contain the address. */
  async setLocalHttps(projectId: string, enabled: boolean) {
    const [updated] = await this.db.update(projects)
      .set({ localHttps: enabled, updatedAt: new Date() })
      .where(eq(projects.id, projectId))
      .returning();
    if (!updated) {
      throw new ProjectNotFoundError();
    }

    const previousUrl = localAppUrl(updated.slug, !enabled);
    const nextUrl = localAppUrl(updated.slug, enabled);
    let changedSettings = 0;
    for (const setting of await this.environmentService.list(projectId)) {
      if (setting.value === previousUrl || setting.value.startsWith(`${previousUrl}/`)) {
        await this.environmentService.upsert(projectId, setting.key, nextUrl + setting.value.slice(previousUrl.length));
        changedSettings += 1;
      }
    }

    await this.runtime.syncRoutes();
    return { localHttps: enabled, address: nextUrl, changedSettings };
  }

  async findFreeSlug(base: string): Promise<string> {
    const rows = await this.db.select({ slug: projects.slug }).from(projects)
      .where(or(eq(projects.slug, base), and(like(projects.slug, `${base}-%`))));
    const taken = new Set(rows.map((row) => row.slug));

    let candidate = base;
    for (let number = 2; taken.has(candidate); number += 1) {
      candidate = `${base}-${number}`;
    }
    return candidate;
  }
}
