import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { ensureProjectAccess, requireActor, requireScope } from '../auth/auth-utils.js';
import type { ProjectsService } from '../projects/projects.service.js';
import { gitSourceSchema, imageSourceSchema } from '../projects/project-services.schema.js';
import type { AutomationService } from './automation.service.js';

export const scheduledRequestSchema = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(64),
  path: z.string().trim().min(1).max(2_000).regex(/^\/(?!\/)[^\s#\\]*$/, 'The address has to start with /, for example /api/cron/daily'),
  method: z.enum(['GET', 'POST']),
  secretSetting: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(255).nullable(),
  intervalMinutes: z.number().int().min(1).max(1_440).nullable(),
  frequency: z.enum(['daily', 'weekly']).nullable(),
  weekday: z.number().int().min(0).max(6),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  timeZone: z.string().max(64).refine((value) => {
    try { return Boolean(new Intl.DateTimeFormat('en', { timeZone: value })); } catch { return false; }
  }, 'This time zone is not known'),
  enabled: z.boolean()
}).refine((value) => value.intervalMinutes !== null || (value.frequency !== null && value.time !== null), 'Choose when it should run');

export const createAutomationRoutes = ({ automation, projectsService }: { automation: AutomationService; projectsService: ProjectsService }): FastifyPluginAsync => async (app) => {
  const authorize = async (request: FastifyRequest, scope: 'projects:read' | 'projects:write') => {
    const actor = requireActor(request);
    const { projectId } = z.object({ projectId: z.guid() }).parse(request.params);
    requireScope(actor, scope);
    await ensureProjectAccess(projectsService, { projectId, actor });
    return projectId;
  };
  const scheduleId = (request: FastifyRequest) => z.object({ scheduleId: z.guid() }).parse(request.params).scheduleId;

  app.get('/projects/:projectId/schedules', async (request) => ({ data: await automation.list(await authorize(request, 'projects:read')) }));

  app.post('/projects/:projectId/schedules', async (request, reply) => {
    const projectId = await authorize(request, 'projects:write');
    return reply.code(201).send({ data: await automation.create(projectId, scheduledRequestSchema.parse(request.body)) });
  });

  app.put('/projects/:projectId/schedules/:scheduleId', async (request) => {
    const projectId = await authorize(request, 'projects:write');
    return { data: await automation.update(projectId, scheduleId(request), scheduledRequestSchema.parse(request.body)) };
  });

  app.delete('/projects/:projectId/schedules/:scheduleId', async (request, reply) => {
    const projectId = await authorize(request, 'projects:write');
    await automation.remove(projectId, scheduleId(request));
    return reply.code(204).send();
  });

  app.post('/projects/:projectId/schedules/:scheduleId/run', async (request) => {
    const projectId = await authorize(request, 'projects:write');
    return { data: await automation.runNow(projectId, scheduleId(request)) };
  });

  app.put('/projects/:projectId/source', async (request) => {
    const projectId = await authorize(request, 'projects:write');
    const source = z.union([gitSourceSchema, imageSourceSchema]).parse(request.body);
    await automation.changeSource(projectId, source);
    return { data: source };
  });

  app.put('/projects/:projectId/auto-deploy', async (request) => {
    const projectId = await authorize(request, 'projects:write');
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    requireScope(requireActor(request), 'deployments:write');
    await automation.setAutoDeploy(projectId, enabled);
    return { data: { enabled } };
  });
};
