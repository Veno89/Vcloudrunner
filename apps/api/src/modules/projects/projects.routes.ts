import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import {
  assertUserAccess,
  ensureProjectAccess,
  ensureProjectDeletionAccess,
  ensureProjectMembershipManagementAccess,
  ensureProjectOwnershipTransferAccess,
  requireActor,
  requireScope
} from '../auth/auth-utils.js';
import { projectServicesSchema } from './project-services.schema.js';
import { checkDomain } from './domain-check.js';
import type { ProjectsService } from './projects.service.js';

const createProjectSchema = z.object({
  userId: z.string().uuid(),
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
  userId: z.string().uuid()
});

const projectByIdParamsSchema = z.object({
  projectId: z.string().uuid()
});

const projectDomainsQuerySchema = z.object({
  includeDiagnostics: z.enum(['true', 'false']).optional()
});

const projectMemberByIdParamsSchema = z.object({
  projectId: z.string().uuid(),
  memberUserId: z.string().uuid()
});

const projectInvitationByIdParamsSchema = z.object({
  projectId: z.string().uuid(),
  invitationId: z.string().uuid()
});

const projectDomainByIdParamsSchema = z.object({
  projectId: z.string().uuid(),
  domainId: z.string().uuid()
});

const projectInvitationClaimParamsSchema = z.object({
  claimToken: z.string().trim().min(8).max(64).regex(/^[a-z0-9-]+$/i)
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

const projectMemberRoleSchema = z.enum(['viewer', 'editor', 'admin']);

const inviteProjectMemberSchema = z.object({
  email: z.string().trim().max(320).email(),
  role: projectMemberRoleSchema.default('viewer')
});

const updateProjectMemberSchema = z.object({
  role: projectMemberRoleSchema
});

const transferProjectOwnershipSchema = z.object({
  userId: z.string().uuid()
});

export const createProjectsRoutes = (
  projectsService: ProjectsService
): FastifyPluginAsync => async (app) => {
  app.get('/project-invitations/claim/:claimToken', async (request) => {
    const { claimToken } = projectInvitationClaimParamsSchema.parse(request.params);

    const invitation = await projectsService.getProjectInvitationClaim(claimToken);

    return { data: invitation };
  });

  app.post('/project-invitations/claim/:claimToken/accept', async (request) => {
    const actor = requireActor(request);
    const { claimToken } = projectInvitationClaimParamsSchema.parse(request.params);

    const invitation = await projectsService.acceptProjectInvitationClaim({
      claimToken,
      actorUserId: actor.userId
    });

    return { data: invitation };
  });

  app.post('/projects', async (request, reply) => {
    const actor = requireActor(request);
    const payload = createProjectSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    assertUserAccess(actor, payload.userId);

    const project = await projectsService.createProject(payload);

    return reply.code(201).send({ data: project });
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

    return { data: project };
  });

  app.patch('/projects/:projectId', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = updateProjectSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const updated = await projectsService.updateProject(projectId, payload);

    return { data: updated };
  });

  app.delete('/projects/:projectId', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectDeletionAccess(projectsService, { projectId, actor });

    const { deleteData } = z.object({ deleteData: z.enum(['true', 'false']).optional() }).parse(request.query);
    await projectsService.removeProject({
      projectId,
      deleteData: deleteData === 'true'
    });

    return reply.code(204).send();
  });

  app.get('/projects/:projectId/members', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:read');
    await ensureProjectAccess(projectsService, { projectId, actor });

    const members = await projectsService.listProjectMembers(projectId);

    return { data: members };
  });

  app.get('/projects/:projectId/domains', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const { includeDiagnostics } = projectDomainsQuerySchema.parse(request.query ?? {});

    requireScope(actor, 'projects:read');
    await ensureProjectAccess(projectsService, { projectId, actor });

    const domains = await projectsService.listProjectDomains(projectId, {
      includeDiagnostics: includeDiagnostics === 'true'
    });

    return { data: domains };
  });

  app.post('/projects/:projectId/domains', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = createProjectDomainSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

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
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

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

  app.post('/projects/:projectId/domains/:domainId/verify', async (request) => {
    const actor = requireActor(request);
    const { projectId, domainId } = projectDomainByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const domain = await projectsService.verifyProjectDomainClaim({
      projectId,
      domainId
    });

    return { data: domain };
  });

  app.get('/projects/:projectId/invitations', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:read');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const invitations = await projectsService.listProjectInvitations(projectId);

    return { data: invitations };
  });

  app.post('/projects/:projectId/members', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = inviteProjectMemberSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const member = await projectsService.inviteProjectMember({
      projectId,
      email: payload.email,
      role: payload.role,
      invitedBy: actor.userId
    });

    return reply.code(201).send({ data: member });
  });

  app.put('/projects/:projectId/invitations/:invitationId', async (request) => {
    const actor = requireActor(request);
    const { projectId, invitationId } = projectInvitationByIdParamsSchema.parse(request.params);
    const payload = updateProjectMemberSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const invitation = await projectsService.updateProjectInvitation({
      projectId,
      invitationId,
      role: payload.role,
      invitedBy: actor.userId
    });

    return { data: invitation };
  });

  app.delete('/projects/:projectId/invitations/:invitationId', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId, invitationId } = projectInvitationByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    await projectsService.removeProjectInvitation({
      projectId,
      invitationId
    });

    return reply.code(204).send();
  });

  app.post('/projects/:projectId/invitations/:invitationId/redeliver', async (request) => {
    const actor = requireActor(request);
    const { projectId, invitationId } = projectInvitationByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const result = await projectsService.redeliverProjectInvitation({
      projectId,
      invitationId
    });

    return { data: result };
  });

  app.put('/projects/:projectId/members/:memberUserId', async (request) => {
    const actor = requireActor(request);
    const { projectId, memberUserId } = projectMemberByIdParamsSchema.parse(request.params);
    const payload = updateProjectMemberSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    const member = await projectsService.updateProjectMemberRole({
      projectId,
      userId: memberUserId,
      role: payload.role
    });

    return { data: member };
  });

  app.delete('/projects/:projectId/members/:memberUserId', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId, memberUserId } = projectMemberByIdParamsSchema.parse(request.params);

    requireScope(actor, 'projects:write');
    await ensureProjectMembershipManagementAccess(projectsService, { projectId, actor });

    await projectsService.removeProjectMember({
      projectId,
      userId: memberUserId
    });

    return reply.code(204).send();
  });

  app.post('/projects/:projectId/ownership', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectByIdParamsSchema.parse(request.params);
    const payload = transferProjectOwnershipSchema.parse(request.body);

    requireScope(actor, 'projects:write');
    await ensureProjectOwnershipTransferAccess(projectsService, { projectId, actor });

    const member = await projectsService.transferProjectOwnership({
      projectId,
      userId: payload.userId
    });

    return { data: member };
  });
};
