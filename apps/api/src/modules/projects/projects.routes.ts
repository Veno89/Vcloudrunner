import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import {
  assertUserAccess,
  ensureProjectAccess,
  requireActor,
  requireScope
} from '../auth/auth-utils.js';
import { projectServicesSchema } from './project-services.schema.js';
import { checkDomain } from './domain-check.js';
import type { ProjectsService } from './projects.service.js';
import { withoutPassword } from './projects.repository.js';

const createProjectSchema = z.object({
  userId: z.guid(),
  name: z.string().min(3).max(64),
  slug: z.string().min(3).max(64).regex(/^[a-z0-9-]+$/),
  gitRepositoryUrl: z.string().url(),
  defaultBranch: z.string().min(1).max(255).optional(),
  services: projectServicesSchema.optional(),
  githubInstallationId: z.number().int().positive().optional()
});

const updateProjectSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  gitRepositoryUrl: z.string().url().optional(),
  defaultBranch: z.string().min(1).max(255).optional(),
  services: projectServicesSchema.optional()
}).refine(
  (data) => Object.keys(data).length > 0,
  'At least one field must be provided'
);

const userProjectsParamsSchema = z.object({
  userId: z.guid()
});

const projectByIdParamsSchema = z.object({
  projectId: z.guid()
});

const projectDomainByIdParamsSchema = z.object({
  projectId: z.guid(),
  domainId: z.guid()
});

const createProjectDomainSchema = z.object({
  host: z.string()
    .trim()
    .toLowerCase()
    .min(4)
    .max(253)
    .regex(
      /^(?=.{1,253}$)(?!-)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i,
      'host must be a valid DNS hostname without protocol or path'
    )
});

export const createProjectsRoutes = (
  projectsService: ProjectsService
): FastifyPluginAsync => async (app) => {
  app.post('/projects', async (request, reply) => {
    const actor = requireActor(request);
    const payload = createProjectSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    assertUserAccess(actor, payload.userId);

    const project = await projectsService.createProject(payload);

    return reply.code(201).send({ data: withoutPassword(project) });
  });

  app.get('/users/:userId/projects', async (request) => {
    const actor = requireActor(request);
    const { userId } = userProjectsParamsSchema.parse(request.params);

    requireScope(actor, 'projects:read');
    assertUserAccess(actor, userId);

    const projects = await projectsService.listProjectsByUser(userId);

    return { data: projects };
  });

  app.get('/projects/:projectId', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    requireScope(actor, 'projects:read');
    const project = await ensureProjectAccess(projectsService, { projectId, actor });

    return { data: withoutPassword(project) };
  });

  app.patch('/projects/:projectId', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = updateProjectSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });

    const updated = await projectsService.updateProject(projectId, payload);

    return { data: withoutPassword(updated) };
  });

  app.delete('/projects/:projectId', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });

    const { deleteData } = z.object({ deleteData: z.enum(['true', 'false']).optional() }).parse(request.query);
    await projectsService.removeProject({
      projectId,
      deleteData: deleteData === 'true'
    });

    return reply.code(204).send();
  });

  app.get('/projects/:projectId/domains', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:read');
    await ensureProjectAccess(projectsService, { projectId, actor });

    return { data: await projectsService.listProjectDomains(projectId) };
  });

  app.post('/projects/:projectId/domains', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = createProjectDomainSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });

    const domain = await projectsService.createProjectDomain({
      projectId,
      host: payload.host
    });

    return reply.code(201).send({ data: domain });
  });

  app.delete('/projects/:projectId/domains/:domainId', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId, domainId } = projectDomainByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });

    await projectsService.removeProjectDomain({
      projectId,
      domainId
    });

    return reply.code(204).send();
  });

  app.post('/projects/:projectId/domains/:domainId/check', async (request) => {
    const actor = requireActor(request);
    const { projectId, domainId } = projectDomainByIdParamsSchema.parse(request.params);
    requireScope(actor, 'projects:read');
    await ensureProjectAccess(projectsService, { projectId, actor });
    return { data: { result: await checkDomain(await projectsService.getDomainHost(projectId, domainId)) } };
  });
};
