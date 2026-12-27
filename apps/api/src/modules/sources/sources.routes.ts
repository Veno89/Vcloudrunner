import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';

import type { HostMetrics } from '@vcloudrunner/shared-types';

import { UnauthorizedError } from '../../server/domain-errors.js';
import { ensureProjectAccess, requireActor, requireScope } from '../auth/auth-utils.js';
import type { OverviewServiceReader } from '../overview/overview.service.js';
import { scheduledRequestSchema } from '../automation/automation.routes.js';
import { gitSourceSchema, imageSourceSchema, projectServicesSchema } from '../projects/project-services.schema.js';
import { withoutPassword } from '../projects/projects.repository.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { FolderImportsService } from './folder-imports.service.js';
import { describeTask, type HostAgentService } from './host-agent.service.js';
import type { ProjectLaunchService } from './project-launch.service.js';

const idParamsSchema = z.object({ id: z.guid() });
const projectParamsSchema = z.object({ projectId: z.guid() });

const startImportSchema = z.object({
  projectId: z.guid().optional(),
  chooseFolder: z.boolean().optional(),
  noCache: z.boolean().optional(),
  folderAsItIs: z.boolean().optional(),
  evenIfUnchanged: z.boolean().optional()
});

const settingKeySchema = z.string().min(1).max(255).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Names may only contain letters, digits and underscores');

const launchSchema = z.object({
  name: z.string().trim().min(1).max(64),
  source: z.discriminatedUnion('type', [
    z.object({ type: z.literal('folder'), importId: z.guid() }),
    gitSourceSchema.extend({
      type: z.literal('git'),
      githubInstallationId: z.number().int().positive().optional()
    }),
    imageSourceSchema.extend({ type: z.literal('image') })
  ]),
  services: projectServicesSchema,
  settings: z.array(z.discriminatedUnion('from', [
    z.object({ key: settingKeySchema, from: z.literal('value'), value: z.string().max(65_536) }),
    z.object({ key: settingKeySchema, from: z.literal('generated') }),
    z.object({ key: settingKeySchema, from: z.literal('folder') }),
    z.object({ key: settingKeySchema, from: z.literal('app-url') })
  ])).max(500).default([]),
  databases: z.array(z.object({
    name: z.string().min(1).max(48).regex(/^[a-z][a-z0-9-]*$/),
    envKey: settingKeySchema,
    serviceNames: z.array(z.string()).max(12),
    verifyTls: z.boolean().optional()
  })).max(5).default([]),
  redis: z.object({ envKey: settingKeySchema }).optional(),
  schedules: z.array(scheduledRequestSchema).max(50).default([]),
  localHttps: z.boolean().optional()
});

const visibilitySchema = z.object({ visibility: z.enum(['local', 'network', 'public']) });

export interface SourcesRoutesDependencies {
  folderImports: FolderImportsService;
  launchService: ProjectLaunchService;
  agent: HostAgentService;
  projectsService: ProjectsService;
  overview: OverviewServiceReader;
}

/** Routes used by the dashboard. */
export const createSourcesRoutes = (dependencies: SourcesRoutesDependencies): FastifyPluginAsync => async (app) => {
  const { folderImports, launchService, projectsService, overview } = dependencies;

  app.post('/folder-imports', async (request, reply) => {
    const actor = requireActor(request);
    const payload = startImportSchema.parse(request.body ?? {});
    requireScope(actor, 'projects:write');
    if (payload.projectId) {
      requireScope(actor, 'deployments:write');
      await ensureProjectAccess(projectsService, { projectId: payload.projectId, actor });
    }
    return reply.code(202).send({ data: await folderImports.start({ userId: actor.userId, ...payload }) });
  });

  app.get('/folder-imports/:id', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:read');
    return { data: await folderImports.get(actor.userId, idParamsSchema.parse(request.params).id) };
  });

  app.delete('/folder-imports/:id', async (request, reply) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    await folderImports.cancel(actor.userId, idParamsSchema.parse(request.params).id);
    return reply.code(204).send();
  });

  app.post('/source-analysis', { config: { rateLimit: { max: 20, timeWindow: 60_000 } } }, async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    return { data: await launchService.analyzeRepository(gitSourceSchema.extend({ githubInstallationId: z.number().int().positive().optional() }).parse(request.body)) };
  });

  app.post('/launch', async (request, reply) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    requireScope(actor, 'deployments:write');
    const payload = launchSchema.parse(request.body);
    return reply.code(201).send({
      data: await launchService.launch({ ...payload, userId: actor.userId, correlationId: request.id })
    });
  });

  app.put('/projects/:projectId/visibility', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectParamsSchema.parse(request.params);
    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });
    return { data: withoutPassword(await launchService.setVisibility(projectId, visibilitySchema.parse(request.body).visibility)) };
  });

  app.put('/projects/:projectId/access-password', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectParamsSchema.parse(request.params);
    const { password } = z.object({ password: z.string().min(8, 'Use at least 8 characters').max(200).nullable() }).parse(request.body);
    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });
    await launchService.setAccessPassword(projectId, password);
    return { data: { protected: password !== null } };
  });

  app.post('/projects/:projectId/redis', async (request, reply) => {
    const actor = requireActor(request);
    const { projectId } = projectParamsSchema.parse(request.params);
    const { envKey } = z.object({ envKey: settingKeySchema.default('REDIS_URL') }).parse(request.body ?? {});
    requireScope(actor, 'projects:write');
    requireScope(actor, 'deployments:write');
    await ensureProjectAccess(projectsService, { projectId, actor });
    return reply.code(202).send({ data: await launchService.addRedis({ projectId, envKey, correlationId: request.id }) });
  });

  app.put('/projects/:projectId/home-devices', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectParamsSchema.parse(request.params);
    const { allowed } = z.object({ allowed: z.boolean() }).parse(request.body);
    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });
    await launchService.setReachesHome(projectId, allowed);
    return { data: { allowed } };
  });

  app.put('/projects/:projectId/local-https', async (request) => {
    const actor = requireActor(request);
    const { projectId } = projectParamsSchema.parse(request.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(request.body);
    requireScope(actor, 'projects:write');
    await ensureProjectAccess(projectsService, { projectId, actor });
    return { data: await launchService.setLocalHttps(projectId, enabled) };
  });

  app.get('/overview', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:read');
    const { projectId } = z.object({ projectId: z.guid().optional() }).parse(request.query);
    return { data: await overview.read(actor.userId, projectId) };
  });
};

const hostSchema = z.object({
  computerName: z.string().max(255),
  operatingSystem: z.string().max(255),
  cpuPercent: z.number().min(0).max(100).nullable(),
  memoryTotalBytes: z.number().nonnegative(),
  memoryFreeBytes: z.number().nonnegative(),
  diskTotalBytes: z.number().nonnegative(),
  diskFreeBytes: z.number().nonnegative(),
  lanAddresses: z.array(z.union([z.ipv4(), z.ipv6()])).max(16),
  programVersion: z.string().regex(/^[0-9a-f]{40}$/).nullable().optional(),
  skippedVersion: z.string().regex(/^[0-9a-f]{40}$/).nullable().optional(),
  programsCheckedAt: z.iso.date().nullable().optional()
});

const folderSchema = z.object({
  folderId: z.string().regex(/^[0-9a-f]{32}$/),
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096)
});

const resultSchema = z.object({
  status: z.enum(['done', 'cancelled', 'failed']),
  code: z.string().max(64).optional(),
  message: z.string().max(2000).optional(),
  unreadable: z.number().int().nonnegative().optional(),
  newCommits: z.number().int().nonnegative().optional(),
  changedFiles: z.number().int().nonnegative().optional()
});

/** Routes used by the folder helper on this computer, protected by its own token. */
export const createHostAgentRoutes = (
  dependencies: Pick<SourcesRoutesDependencies, 'agent' | 'folderImports'>
): FastifyPluginAsync => async (app) => {
  const { agent, folderImports } = dependencies;

  app.addContentTypeParser('application/gzip', (_request, payload, done) => done(null, payload));
  app.addHook('onRequest', async (request) => {
    if (!agent.authenticate(request.headers.authorization)) {
      throw new UnauthorizedError();
    }
    agent.touch();
  });

  app.post('/poll', async (request, reply) => {
    const host = z.object({ host: hostSchema.optional() }).safeParse(request.body);
    const abandoned = new AbortController();
    // The proxy keeps the connection open for the next request, so the listener has to go again.
    const { socket } = request.raw;
    const onClose = () => abandoned.abort();
    socket.once('close', onClose);
    const task = await agent.poll(host.success ? (host.data.host as HostMetrics | undefined) ?? null : null, abandoned.signal).finally(() => socket.off('close', onClose));
    return reply.type('text/plain').send(task ? describeTask(task) : '');
  });

  // While the helper is busy, for example with an open folder window.
  app.post('/alive', async (request) => {
    const host = z.object({ host: hostSchema.optional() }).safeParse(request.body);
    agent.update(host.success ? (host.data.host as HostMetrics | undefined) ?? null : null);
    return { data: { ok: true } };
  });

  // Answers with an error as soon as nobody waits for the task any more.
  app.get('/tasks/:id', async (request) => {
    await folderImports.requireActive(idParamsSchema.parse(request.params).id);
    return { data: { ok: true } };
  });

  app.post('/tasks/:id/fetching', async (request) => {
    await folderImports.fetching(idParamsSchema.parse(request.params).id);
    return { data: { ok: true } };
  });

  app.post('/tasks/:id/folder', async (request) => {
    await folderImports.folderChosen(idParamsSchema.parse(request.params).id, folderSchema.parse(request.body));
    return { data: { ok: true } };
  });

  app.put('/tasks/:id/content', { config: { rateLimit: false } }, async (request) => {
    await folderImports.receive(idParamsSchema.parse(request.params).id, request.body as NodeJS.ReadableStream as never);
    return { data: { ok: true } };
  });

  app.post('/tasks/:id/result', async (request) => {
    await folderImports.finish(idParamsSchema.parse(request.params).id, resultSchema.parse(request.body));
    return { data: { ok: true } };
  });
};
