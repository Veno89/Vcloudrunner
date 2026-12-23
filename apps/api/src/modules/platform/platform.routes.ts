import { and, asc, eq, gte } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../db/client.js';
import { resourceSamples } from '../../db/schema.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import { ensureProjectAccess, requireActor, requireScope } from '../auth/auth-utils.js';
import type { NotificationsService } from '../automation/notifications.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import { ensurePlatformOwner } from './platform-owner.js';

const HOUR_MS = 60 * 60_000;

interface PlatformRoutesDependencies {
  db: DbClient;
  runtime: Pick<WorkerRuntime, 'getStorageUsage' | 'cleanUpStorage' | 'removeLeftoverFiles'>;
  projectsService: ProjectsService;
  notifications: Pick<NotificationsService, 'isEnabled' | 'setEnabled'>;
}

export const createPlatformRoutes = ({ db, runtime, projectsService, notifications }: PlatformRoutesDependencies): FastifyPluginAsync => async (app) => {
  app.get('/platform/storage', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:read');
    await ensurePlatformOwner(db, actor);
    return { data: await runtime.getStorageUsage() };
  });

  app.post('/platform/storage/cleanup', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    await ensurePlatformOwner(db, actor);
    return { data: await runtime.cleanUpStorage() };
  });

  app.delete('/platform/leftover-files/:volume', async (request, reply) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    await ensurePlatformOwner(db, actor);
    const { volume } = z.object({ volume: z.string().regex(/^vcloudrunner-data-[a-z0-9-]{1,120}$/) }).parse(request.params);
    await runtime.removeLeftoverFiles(volume);
    return reply.code(204).send();
  });

  app.get('/platform/notifications', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:read');
    await ensurePlatformOwner(db, actor);
    return { data: { enabled: await notifications.isEnabled() } };
  });

  app.put('/platform/notifications', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    await ensurePlatformOwner(db, actor);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    await notifications.setEnabled(enabled);
    return { data: { enabled } };
  });

  app.get('/projects/:projectId/resource-history', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:read');
    const { projectId } = z.object({ projectId: z.string().uuid() }).parse(request.params);
    const { hours } = z.object({ hours: z.coerce.number().int().min(1).max(336).default(24) }).parse(request.query);
    await ensureProjectAccess(projectsService, { projectId, actor });

    return {
      data: await db
        .select({ at: resourceSamples.sampledAt, cpuPercent: resourceSamples.cpuPercent, memoryBytes: resourceSamples.memoryBytes })
        .from(resourceSamples)
        .where(and(eq(resourceSamples.projectId, projectId), gte(resourceSamples.sampledAt, new Date(Date.now() - hours * HOUR_MS))))
        .orderBy(asc(resourceSamples.sampledAt))
    };
  });
};
