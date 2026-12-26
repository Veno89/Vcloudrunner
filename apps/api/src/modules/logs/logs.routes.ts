import type { FastifyPluginAsync } from 'fastify';
import { createGzip } from 'node:zlib';
import { PassThrough } from 'node:stream';
import { z } from 'zod';

import { ensureProjectAccess, requireActor, requireScope } from '../auth/auth-utils.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { LogsService } from './logs.service.js';

const paramsSchema = z.object({
  projectId: z.guid(),
  deploymentId: z.guid()
});

function queryInteger<T extends z.ZodNumber>(schema: T, defaultValue: number) {
  return z.preprocess((value) => {
    if (value === undefined) {
      return defaultValue;
    }

    if (typeof value === 'number') {
      return Number.isInteger(value) ? value : value;
    }

    if (typeof value === 'string') {
      const normalized = value.trim();

      if (normalized.length === 0) {
        return defaultValue;
      }

      if (/^-?\d+$/.test(normalized)) {
        return Number(normalized);
      }
    }

    return value;
  }, schema);
}

const querySchema = z.object({
  after: z.string().datetime().optional(),
  limit: queryInteger(z.number().int().min(1).max(1000), 200),
  latest: z.enum(['true', 'false']).transform((value) => value === 'true').optional()
});

const exportQuerySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  format: z.enum(['ndjson', 'ndjson.gz']).default('ndjson')
});

export const createLogsRoutes = (
  logsService: LogsService,
  projectsService: ProjectsService
): FastifyPluginAsync => async (app) => {
  app.get('/projects/:projectId/deployments/:deploymentId/logs', async (request) => {
    const actor = requireActor(request);
    const { projectId, deploymentId } = paramsSchema.parse(request.params);
    const { after, limit, latest } = querySchema.parse(request.query);

    requireScope(actor, 'logs:read');
    await ensureProjectAccess(projectsService, { projectId, actor });
    const data = await logsService.list(projectId, deploymentId, after, limit, latest);
    return { data };
  });

  app.get('/projects/:projectId/deployments/:deploymentId/logs/export', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId, deploymentId } = paramsSchema.parse(request.params);
    const { from, to, format } = exportQuerySchema.parse(request.query);

    requireScope(actor, 'logs:read');
    await ensureProjectAccess(projectsService, { projectId, actor });
    const data = await logsService.export(projectId, deploymentId, from, to);

    const source = new PassThrough();
    for (const item of data) {
      source.write(JSON.stringify({
        id: item.id,
        deploymentId: item.deploymentId,
        level: item.level,
        message: item.message,
        timestamp: item.timestamp
      }) + '\n');
    }
    source.end();

    if (format === 'ndjson.gz') {
      const fileName = `deployment-${deploymentId}-logs.ndjson.gz`;
      reply.header('content-type', 'application/gzip');
      reply.header('content-disposition', `attachment; filename="${fileName}"`);
      return reply.send(source.pipe(createGzip()));
    }

    const fileName = `deployment-${deploymentId}-logs.ndjson`;
    reply.header('content-type', 'application/x-ndjson; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="${fileName}"`);
    return reply.send(source);
  });
};
