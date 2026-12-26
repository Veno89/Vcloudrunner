import { getPrimaryProjectService, normalizeProjectServices } from '@vcloudrunner/shared-types';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, violatesConstraint } from '../../db/errors.js';
import {
  ProjectDeletionNotAllowedError,
  ProjectDomainAlreadyExistsError,
  ProjectDomainNotFoundError,
  ProjectDomainRemovalNotAllowedError,
  ProjectDomainReservedError,
  ProjectNotFoundError,
  ProjectServiceRemovalBlockedError,
  ProjectSlugTakenError
} from '../../server/domain-errors.js';
import { defaultProjectDomainRouteService, type ProjectDomainRouteManager } from '../../services/project-domain-route.service.js';
import { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import { ProjectDomainsRepository, type ProjectDomainRecord } from './project-domains.repository.js';
import { ProjectsRepository, type CreateProjectInput, type UpdateProjectInput } from './projects.repository.js';

function defaultHostOf(projectSlug: string) {
  return `${projectSlug}.${env.PLATFORM_DOMAIN}`;
}

export class ProjectsService {
  private readonly repository: ProjectsRepository;
  private readonly domainsRepository: ProjectDomainsRepository;

  constructor(
    db: DbClient,
    private readonly domainRoutes: ProjectDomainRouteManager = defaultProjectDomainRouteService,
    private readonly projectDatabasesService: ProjectDatabasesService = new ProjectDatabasesService(db)
  ) {
    this.repository = new ProjectsRepository(db);
    this.domainsRepository = new ProjectDomainsRepository(db);
  }

  private async requireProject(projectId: string) {
    const project = await this.repository.findById(projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }
    return project;
  }

  async createProject(input: CreateProjectInput) {
    try {
      return await this.repository.create({
        ...input,
        services: normalizeProjectServices(input.services)
      });
    } catch (error) {
      if (violatesConstraint(error, UNIQUE_VIOLATION, 'projects_slug_unique')) {
        throw new ProjectSlugTakenError();
      }

      throw error;
    }
  }

  async updateProject(projectId: string, input: UpdateProjectInput) {
    if (input.services) {
      const activeDeployments = await this.repository.listActiveDeployments(projectId);
      const newServiceNames = new Set(input.services.map((s) => s.name));
      const blockedRemovals = activeDeployments
        .filter((d) => !newServiceNames.has(d.serviceName))
        .map((d) => d.serviceName);

      if (blockedRemovals.length > 0) {
        throw new ProjectServiceRemovalBlockedError([...new Set(blockedRemovals)]);
      }

      input = { ...input, services: normalizeProjectServices(input.services) };
    }

    const updated = await this.repository.updateProject(projectId, input);
    if (!updated) {
      throw new ProjectNotFoundError();
    }

    return updated;
  }

  listProjectsByUser(userId: string) {
    return this.repository.findAllByUser(userId);
  }

  getProjectById(projectId: string) {
    return this.repository.findById(projectId);
  }

  async listProjectDomains(projectId: string): Promise<ProjectDomainRecord[]> {
    await this.requireProject(projectId);
    return this.domainsRepository.listDomains(projectId);
  }

  async createProjectDomain(input: { projectId: string; host: string }): Promise<ProjectDomainRecord> {
    const project = await this.requireProject(input.projectId);

    const host = input.host.trim().toLowerCase().replace(/\.+$/g, '');
    if (host === env.PLATFORM_DOMAIN || host.endsWith(`.${env.PLATFORM_DOMAIN}`)) {
      throw new ProjectDomainReservedError();
    }

    const publicService = getPrimaryProjectService(normalizeProjectServices(project.services));
    try {
      return await this.domainsRepository.createDomain({
        projectId: input.projectId,
        host,
        targetPort: publicService.runtime?.containerPort ?? env.DEPLOYMENT_DEFAULT_CONTAINER_PORT
      });
    } catch (error) {
      if (violatesConstraint(error, UNIQUE_VIOLATION, 'domains_host_unique')) {
        throw new ProjectDomainAlreadyExistsError();
      }

      throw error;
    }
  }

  async getDomainHost(projectId: string, domainId: string): Promise<string> {
    const record = await this.domainsRepository.findDomainById(projectId, domainId);
    if (!record) {
      throw new ProjectDomainNotFoundError();
    }
    return record.host;
  }

  async removeProjectDomain(input: { projectId: string; domainId: string }) {
    const project = await this.requireProject(input.projectId);

    const record = await this.domainsRepository.findDomainById(input.projectId, input.domainId);
    if (!record) {
      throw new ProjectDomainNotFoundError();
    }

    if (record.host === defaultHostOf(project.slug)) {
      throw new ProjectDomainReservedError();
    }

    if (record.deploymentStatus === 'queued' || record.deploymentStatus === 'building') {
      throw new ProjectDomainRemovalNotAllowedError();
    }

    if (!await this.domainsRepository.removeDomain(input.projectId, input.domainId)) {
      throw new ProjectDomainNotFoundError();
    }

    await this.domainRoutes.syncRoutes();
  }

  async removeProject(input: {
    projectId: string;
    /** Also deletes stored files. Databases of the project are always removed. */
    deleteData?: boolean;
  }) {
    await this.requireProject(input.projectId);

    const activeDeployments = await this.repository.listActiveDeployments(input.projectId);
    if (activeDeployments.length > 0) {
      throw new ProjectDeletionNotAllowedError(
        activeDeployments.map((deployment) => deployment.serviceName)
      );
    }

    // Containers go first: an application must not lose its database while it is still running.
    await this.domainRoutes.removeProject(input.projectId, { deleteData: input.deleteData === true });

    const projectDatabases = await this.projectDatabasesService.listProjectDatabases(input.projectId);
    for (const projectDatabase of projectDatabases) {
      await this.projectDatabasesService.removeProjectDatabase({
        projectId: input.projectId,
        databaseId: projectDatabase.id
      });
    }

    const deletedProject = await this.repository.deleteProject(input.projectId);
    if (!deletedProject) {
      throw new ProjectNotFoundError();
    }
  }
}
