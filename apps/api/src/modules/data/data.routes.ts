import type { Readable } from 'node:stream';

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../db/client.js';
import { ensureProjectAccess, requireActor, requireScope } from '../auth/auth-utils.js';
import { ensurePlatformOwner } from '../platform/platform-owner.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { DataService } from './data.service.js';

const folderSchema = z.object({ service: z.string().max(32), volume: z.string().max(40), path: z.string().max(2_000).default('') });

export const createDataRoutes = ({ db, data, projectsService }: { db: DbClient; data: DataService; projectsService: ProjectsService }): FastifyPluginAsync => async (app) => {
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));

  const authorize = async (request: FastifyRequest, scope: 'projects:read' | 'projects:write') => {
    const actor = requireActor(request);
    const { projectId } = z.object({ projectId: z.guid() }).parse(request.params);
    requireScope(actor, scope);
    await ensureProjectAccess(projectsService, { projectId, actor });
    return projectId;
  };
  const databaseId = (request: FastifyRequest) => z.object({ databaseId: z.guid() }).parse(request.params).databaseId;

  app.get('/projects/:projectId/databases/:databaseId/content', { config: { rateLimit: false } }, async (request, reply) => {
    // A copy contains everything, like a backup, so reading rights are not enough.
    const projectId = await authorize(request, 'projects:write');
    const { content, fileName } = await data.readDatabase(projectId, databaseId(request));
    return reply.type('application/sql').header('content-disposition', `attachment; filename="${fileName}"`).send(content);
  });

  app.put('/projects/:projectId/databases/:databaseId/content', { config: { rateLimit: false } }, async (request, reply) => {
    const projectId = await authorize(request, 'projects:write');
    return reply.code(202).send({ data: await data.fillDatabase(projectId, databaseId(request), request.body as Readable) });
  });

  app.get('/projects/:projectId/databases/:databaseId/fill', async (request) => {
    await authorize(request, 'projects:read');
    return { data: data.readFill(databaseId(request)) };
  });

  app.get('/projects/:projectId/files', async (request) => {
    const projectId = await authorize(request, 'projects:read');
    const { service, ...folder } = folderSchema.parse(request.query);
    return { data: await data.listFiles({ projectId, serviceName: service, ...folder }) };
  });

  app.get('/projects/:projectId/files/content', { config: { rateLimit: false } }, async (request, reply) => {
    const projectId = await authorize(request, 'projects:write');
    const { service, ...file } = folderSchema.parse(request.query);
    const { content, sizeBytes } = await data.readFile({ projectId, serviceName: service, ...file });
    return reply.type('application/octet-stream').header('content-length', sizeBytes).send(content);
  });

  app.put('/projects/:projectId/files/content', { config: { rateLimit: false } }, async (request) => {
    const projectId = await authorize(request, 'projects:write');
    const { service, name, ...folder } = folderSchema.extend({ name: z.string().min(1).max(255) }).parse(request.query);
    await data.writeFile({ projectId, serviceName: service, name, ...folder, content: request.body as Readable });
    return { data: { ok: true } };
  });

  app.get('/platform/database-access', async (request) => {
    requireScope(requireActor(request), 'projects:read');
    return { data: await data.readDatabaseAccess() };
  });

  app.put('/platform/database-access', async (request) => {
    const actor = requireActor(request);
    requireScope(actor, 'projects:write');
    await ensurePlatformOwner(db, actor);
    return { data: await data.setDatabaseAccess(z.object({ open: z.boolean() }).parse(request.body).open) };
  });
};

/** Asked by the service that passes connections on, before it lets a database program through. */
export const createEdgeRoutes = ({ data }: { data: Pick<DataService, 'readDatabaseAccess'> }): FastifyPluginAsync => async (app) => {
  app.get('/database', async () => ({ open: (await data.readDatabaseAccess()).openUntil !== null }));
};
