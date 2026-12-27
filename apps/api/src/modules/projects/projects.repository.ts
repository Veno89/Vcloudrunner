import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { ProjectServiceDefinition, ProjectSourceType, ProjectVisibility } from '@vcloudrunner/shared-types';

import type { DbClient } from '../../db/client.js';
import {
  containers,
  deploymentLogs,
  deployments,
  domains,
  environmentVariables,
  projects,
  sourceSnapshots
} from '../../db/schema.js';

export interface CreateProjectInput {
  userId: string;
  name: string;
  slug: string;
  sourceType?: ProjectSourceType;
  sourceFolderId?: string | null;
  sourceFolderPath?: string | null;
  sourceImage?: string | null;
  localHttps?: boolean;
  reachesHome?: boolean;
  gitRepositoryUrl?: string | null;
  defaultBranch?: string;
  services?: ProjectServiceDefinition[];
  githubInstallationId?: number;
}

export interface UpdateProjectInput {
  name?: string;
  gitRepositoryUrl?: string;
  defaultBranch?: string;
  services?: ProjectServiceDefinition[];
  sourceFolderId?: string;
  sourceFolderPath?: string;
  sourceImage?: string;
  visibility?: ProjectVisibility;
  networkPort?: number | null;
}

export interface ProjectActiveDeploymentRecord {
  id: string;
  projectId: string;
  serviceName: string;
  status: 'queued' | 'building' | 'running';
}

/** What may leave the API. The password in front of an application is only checked, never shown. */
export function withoutPassword<T extends object>(project: T): Omit<T, 'accessPasswordHash'> {
  const visible = { ...project } as T & { accessPasswordHash?: unknown };
  delete visible.accessPasswordHash;
  return visible as Omit<T, 'accessPasswordHash'>;
}

export class ProjectsRepository {
  constructor(private readonly db: DbClient) {}

  async create(input: CreateProjectInput) {
    const [record] = await this.db.insert(projects).values({
      userId: input.userId,
      name: input.name,
      slug: input.slug,
      sourceType: input.sourceType ?? 'git',
      sourceFolderId: input.sourceFolderId ?? null,
      sourceFolderPath: input.sourceFolderPath ?? null,
      sourceImage: input.sourceImage ?? null,
      localHttps: input.localHttps ?? false,
      reachesHome: input.reachesHome ?? false,
      gitRepositoryUrl: input.gitRepositoryUrl ?? null,
      defaultBranch: input.defaultBranch ?? 'main',
      ...(input.services ? { services: input.services } : {}),
      ...(input.githubInstallationId ? { githubInstallationId: input.githubInstallationId } : {})
    }).returning();

    return record!;
  }

  async findAllByUser(userId: string) {
    return this.db
      .select({
        id: projects.id,
        userId: projects.userId,
        name: projects.name,
        slug: projects.slug,
        sourceType: projects.sourceType,
        sourceFolderId: projects.sourceFolderId,
        sourceFolderPath: projects.sourceFolderPath,
        sourceImage: projects.sourceImage,
        visibility: projects.visibility,
        networkPort: projects.networkPort,
        gitRepositoryUrl: projects.gitRepositoryUrl,
        defaultBranch: projects.defaultBranch,
        services: projects.services,
        createdAt: projects.createdAt,
        updatedAt: projects.updatedAt
      })
      .from(projects)
      .where(eq(projects.userId, userId))
      .orderBy(desc(projects.createdAt));
  }

  async findById(id: string) {
    return this.db.query.projects.findFirst({
      where: eq(projects.id, id)
    });
  }

  async updateProject(id: string, input: UpdateProjectInput) {
    const values: Record<string, unknown> = { updatedAt: new Date() };
    if (input.name !== undefined) values.name = input.name;
    if (input.gitRepositoryUrl !== undefined) values.gitRepositoryUrl = input.gitRepositoryUrl;
    if (input.defaultBranch !== undefined) values.defaultBranch = input.defaultBranch;
    if (input.sourceFolderId !== undefined) values.sourceFolderId = input.sourceFolderId;
    if (input.sourceFolderPath !== undefined) values.sourceFolderPath = input.sourceFolderPath;
    if (input.sourceImage !== undefined) values.sourceImage = input.sourceImage;
    if (input.visibility !== undefined) values.visibility = input.visibility;
    if (input.networkPort !== undefined) values.networkPort = input.networkPort;
    if (input.services !== undefined) values.services = input.services;

    const [updated] = await this.db
      .update(projects)
      .set(values)
      .where(eq(projects.id, id))
      .returning();

    return updated ?? null;
  }

  async listActiveDeployments(projectId: string): Promise<ProjectActiveDeploymentRecord[]> {
    return this.db
      .select({
        id: deployments.id,
        projectId: deployments.projectId,
        serviceName: deployments.serviceName,
        status: deployments.status
      })
      .from(deployments)
      .where(and(
        eq(deployments.projectId, projectId),
        inArray(deployments.status, ['queued', 'building'])
      ))
      .orderBy(asc(deployments.createdAt)) as Promise<ProjectActiveDeploymentRecord[]>;
  }

  async deleteProject(projectId: string) {
    return this.db.transaction(async (tx) => {
      const projectDeployments = await tx
        .select({
          id: deployments.id
        })
        .from(deployments)
        .where(eq(deployments.projectId, projectId));
      const deploymentIds = projectDeployments.map((deployment) => deployment.id);

      await tx
        .delete(domains)
        .where(eq(domains.projectId, projectId));

      await tx
        .delete(sourceSnapshots)
        .where(eq(sourceSnapshots.projectId, projectId));

      await tx
        .delete(environmentVariables)
        .where(eq(environmentVariables.projectId, projectId));

      if (deploymentIds.length > 0) {
        await tx
          .delete(deploymentLogs)
          .where(inArray(deploymentLogs.deploymentId, deploymentIds));

        await tx
          .delete(containers)
          .where(inArray(containers.deploymentId, deploymentIds));

        await tx
          .delete(deployments)
          .where(eq(deployments.projectId, projectId));
      }

      const [deletedProject] = await tx
        .delete(projects)
        .where(eq(projects.id, projectId))
        .returning({
          id: projects.id
        });

      return deletedProject ?? null;
    });
  }
}
