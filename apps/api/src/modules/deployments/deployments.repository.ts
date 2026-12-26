import { and, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm';

import type { DbClient } from '../../db/client.js';
import { deploymentLogs, deployments, projects, savedLogs, sourceSnapshots } from '../../db/schema.js';

export interface CreateDeploymentInput {
  projectId: string;
  serviceName?: string;
  commitSha?: string;
  branch?: string;
  runtime?: {
    containerPort?: number;
    memoryMb?: number;
    cpuMillicores?: number;
    healthCheck?: {
      command: string;
      intervalSeconds: number;
      timeoutSeconds: number;
      retries: number;
      startPeriodSeconds: number;
    };
    restartPolicy?: string;
  };
  metadata?: Record<string, unknown>;
  sourceSnapshotId?: string | null;
  /** Ignore the layer cache and build everything again. */
  noCache?: boolean;
}

type ResolvedCreateDeploymentInput = CreateDeploymentInput & {
  serviceName: string;
};

export class DeploymentsRepository {
  constructor(private readonly db: DbClient) {}

  async createIfNoActiveDeployment(input: ResolvedCreateDeploymentInput) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`
        select ${projects.id}
        from ${projects}
        where ${projects.id} = ${input.projectId}
        for update
      `);

      const activeDeployment = await tx.query.deployments.findFirst({
        where: and(
          eq(deployments.projectId, input.projectId),
          eq(deployments.serviceName, input.serviceName),
          inArray(deployments.status, ['queued', 'building'])
        ),
        orderBy: [desc(deployments.createdAt)]
      });

      if (activeDeployment) {
        return null;
      }

      const [record] = await tx.insert(deployments).values({
        projectId: input.projectId,
        serviceName: input.serviceName,
        status: 'queued',
        commitSha: input.commitSha,
        branch: input.branch,
        sourceSnapshotId: input.sourceSnapshotId ?? null,
        metadata: input.metadata ?? {}
      }).returning();

      return record;
    });
  }

  async findByProject(projectId: string, limit?: number) {
    return this.db.query.deployments.findMany({
      where: eq(deployments.projectId, projectId),
      orderBy: [desc(deployments.createdAt)],
      limit
    });
  }

  async listRunningServiceNames(projectId: string): Promise<string[]> {
    const rows = await this.db.select({ name: deployments.serviceName }).from(deployments).where(and(eq(deployments.projectId, projectId), eq(deployments.status, 'running')));
    return rows.map((row) => row.name);
  }

  /** The messages of the version that ran before the current one. */
  async findSavedLogs(projectId: string, serviceName: string) {
    const [row] = await this.db.select({ deploymentId: savedLogs.deploymentId, content: savedLogs.content }).from(savedLogs)
      .innerJoin(deployments, eq(deployments.id, savedLogs.deploymentId))
      .where(and(eq(deployments.projectId, projectId), eq(deployments.serviceName, serviceName)))
      .orderBy(desc(savedLogs.savedAt)).limit(1);
    return row ?? null;
  }

  async findById(projectId: string, deploymentId: string) {
    return this.db.query.deployments.findFirst({
      where: and(
        eq(deployments.projectId, projectId),
        eq(deployments.id, deploymentId)
      )
    });
  }

  async findByIdOnly(deploymentId: string) {
    return this.db.query.deployments.findFirst({ where: eq(deployments.id, deploymentId) });
  }

  /** The version of a service that is running, or that a person stopped. */
  async findCurrentByService(projectId: string, serviceName: string) {
    return this.db.query.deployments.findFirst({
      where: and(
        eq(deployments.projectId, projectId),
        eq(deployments.serviceName, serviceName),
        inArray(deployments.status, ['running', 'stopped']),
        // A cancelled deployment is also "stopped", but never had an image.
        isNotNull(deployments.imageTag)
      ),
      orderBy: [desc(deployments.createdAt)]
    });
  }

  async findLatestReadySnapshot(projectId: string) {
    return this.db.query.sourceSnapshots.findFirst({
      where: and(eq(sourceSnapshots.projectId, projectId), eq(sourceSnapshots.status, 'ready')),
      orderBy: [desc(sourceSnapshots.createdAt)]
    });
  }

  async findSnapshotHash(snapshotId: string) {
    return (await this.db.query.sourceSnapshots.findFirst({ where: eq(sourceSnapshots.id, snapshotId), columns: { contentHash: true } }))?.contentHash ?? null;
  }

  async markCancellationRequested(input: {
    deploymentId: string;
    metadata: Record<string, unknown>;
    requestedByCorrelationId: string;
  }) {
    const nextMetadata = {
      ...input.metadata,
      cancellation: {
        requestedAt: new Date().toISOString(),
        requestedByCorrelationId: input.requestedByCorrelationId
      }
    } satisfies Record<string, unknown>;

    await this.db.update(deployments).set({
      metadata: nextMetadata,
      updatedAt: new Date()
    }).where(eq(deployments.id, input.deploymentId));
  }

  async markStopped(deploymentId: string) {
    await this.db.update(deployments).set({
      status: 'stopped',
      finishedAt: new Date(),
      runtimeUrl: null,
      updatedAt: new Date()
    }).where(eq(deployments.id, deploymentId));
  }

  async markFailed(deploymentId: string, message: string) {
    await this.db.transaction(async (tx) => {
      await tx.update(deployments).set({
        status: 'failed',
        errorCode: message.split(':')[0]!.slice(0, 64),
        errorMessage: message.slice(0, 4000),
        finishedAt: new Date(),
        updatedAt: new Date()
      }).where(eq(deployments.id, deploymentId));

      await tx.insert(deploymentLogs).values({
        deploymentId,
        level: 'error',
        message: message.slice(0, 10000)
      });
    });
  }

  async appendLog(input: { deploymentId: string; level: 'info' | 'warn' | 'error'; message: string }) {
    await this.db.insert(deploymentLogs).values({
      deploymentId: input.deploymentId,
      level: input.level,
      message: input.message.slice(0, 10000)
    });
  }
}
