import { and, asc, eq } from 'drizzle-orm';
import type { DeploymentStatus } from '@vcloudrunner/shared-types';

import type { DbClient } from '../../db/client.js';
import { deployments, domains } from '../../db/schema.js';

export interface ProjectDomainRecord {
  id: string;
  projectId: string;
  /** The deployment that serves this address, or null before the first one. */
  deploymentId: string | null;
  host: string;
  targetPort: number;
  createdAt: Date;
  updatedAt: Date;
}

const domainColumns = {
  id: domains.id,
  projectId: domains.projectId,
  deploymentId: domains.deploymentId,
  host: domains.host,
  targetPort: domains.targetPort,
  createdAt: domains.createdAt,
  updatedAt: domains.updatedAt
};

export class ProjectDomainsRepository {
  constructor(private readonly db: DbClient) {}

  async listDomains(projectId: string): Promise<ProjectDomainRecord[]> {
    return this.db.select(domainColumns).from(domains).where(eq(domains.projectId, projectId)).orderBy(asc(domains.host));
  }

  async createDomain(input: { projectId: string; host: string; targetPort: number }): Promise<ProjectDomainRecord> {
    const [record] = await this.db.insert(domains).values(input).returning(domainColumns);
    return record!;
  }

  async findDomainById(projectId: string, domainId: string): Promise<(ProjectDomainRecord & { deploymentStatus: DeploymentStatus | null }) | null> {
    const [record] = await this.db
      .select({ ...domainColumns, deploymentStatus: deployments.status })
      .from(domains)
      .leftJoin(deployments, eq(deployments.id, domains.deploymentId))
      .where(and(eq(domains.projectId, projectId), eq(domains.id, domainId)))
      .limit(1);
    return record ?? null;
  }

  async removeDomain(projectId: string, domainId: string): Promise<boolean> {
    const rows = await this.db
      .delete(domains)
      .where(and(eq(domains.projectId, projectId), eq(domains.id, domainId)))
      .returning({ id: domains.id });
    return rows.length > 0;
  }
}
