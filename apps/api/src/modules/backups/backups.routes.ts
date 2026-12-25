import type { Readable } from 'node:stream';

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../db/client.js';
import { UnauthorizedError } from '../../server/domain-errors.js';
import { requireActor, requireScope } from '../auth/auth-utils.js';
import { ensurePlatformOwner } from '../platform/platform-owner.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import type { BackupsService } from './backups.service.js';

const idSchema = z.object({ id: z.guid() });
const settingsSchema = z.object({
  automatic: z.boolean(),
  frequency: z.enum(['daily', 'weekly']),
  weekday: z.number().int().min(0).max(6),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time such as 03:00'),
  timeZone: z.string().max(64).refine((value) => {
    try { return Boolean(new Intl.DateTimeFormat('en', { timeZone: value })); } catch { return false; }
  }, 'This time zone is not known'),
  keep: z.number().int().min(1).max(90),
  projectIds: z.array(z.guid()).min(1, 'Select at least one project').max(200).nullable()
});

/** Backups contain the secrets of every project, so only the owner of the server may use them. */
export const createBackupsRoutes = ({ db, backups }: { db: DbClient; backups: BackupsService }): FastifyPluginAsync => async (app) => {
  const requireOwner = async (request: FastifyRequest, scope: 'projects:read' | 'projects:write') => {
    const actor = requireActor(request);
    requireScope(actor, scope);
    await ensurePlatformOwner(db, actor);
    return actor;
  };

  app.get('/backups', async (request) => {
    await requireOwner(request, 'projects:read');
    return { data: await backups.read() };
  });

  app.get('/backups/summary', async (request) => {
    await requireOwner(request, 'projects:read');
    return { data: await backups.summary() };
  });

  app.post('/backups', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    const { projectIds } = z.object({ projectIds: settingsSchema.shape.projectIds.default(null) }).parse(request.body ?? {});
    return reply.code(202).send({ data: await backups.create({ trigger: 'manual', projectIds }) });
  });

  app.put('/backups/settings', async (request) => {
    await requireOwner(request, 'projects:write');
    await backups.updateSettings(settingsSchema.parse(request.body));
    return { data: { ok: true } };
  });

  app.put('/backups/recovery-password', async (request) => {
    await requireOwner(request, 'projects:write');
    const { password } = z.object({ password: z.string().min(12, 'Use at least 12 characters').max(200) }).parse(request.body);
    await backups.setRecoveryPassword(password);
    return { data: { ok: true } };
  });

  app.post('/backups/folder', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    backups.chooseFolder();
    return reply.code(202).send({ data: { ok: true } });
  });

  app.delete('/backups/folder', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    await backups.forgetFolder();
    return reply.code(204).send();
  });

  app.post('/backups/import', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    return reply.code(202).send({ data: await backups.importFile() });
  });

  // Guessing a password has to stay slow.
  app.post('/backups/:id/unlock', { config: { rateLimit: { max: 10, timeWindow: 60_000 } } }, async (request) => {
    await requireOwner(request, 'projects:write');
    const { password } = z.object({ password: z.string().min(1).max(200) }).parse(request.body);
    await backups.unlock(idSchema.parse(request.params).id, password);
    return { data: { ok: true } };
  });

  app.post('/backups/:id/check', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    await backups.check(idSchema.parse(request.params).id);
    return reply.code(202).send({ data: { ok: true } });
  });

  app.post('/backups/:id/copy', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    await backups.copyNow(idSchema.parse(request.params).id);
    return reply.code(202).send({ data: { ok: true } });
  });

  app.post('/backups/:id/restore', async (request, reply) => {
    const actor = await requireOwner(request, 'projects:write');
    requireScope(actor, 'deployments:write');
    const { projectId, name } = z.object({ projectId: z.guid(), name: z.string().trim().min(1).max(64) }).parse(request.body);
    return reply.code(202).send({ data: await backups.restore({ userId: actor.userId, backupId: idSchema.parse(request.params).id, projectId, name }) });
  });

  app.delete('/backups/:id', async (request, reply) => {
    await requireOwner(request, 'projects:write');
    await backups.remove(idSchema.parse(request.params).id);
    return reply.code(204).send();
  });
};

/** Used by the folder helper to store copies outside Docker and to bring files in. */
export const createBackupHelperRoutes = ({ agent, backups }: { agent: HostAgentService; backups: BackupsService }): FastifyPluginAsync => async (app) => {
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
  app.addHook('onRequest', async (request) => {
    if (!agent.authenticate(request.headers.authorization)) throw new UnauthorizedError();
    agent.touch();
  });

  app.post('/backup-tasks/:id/folder', async (request) => {
    const folder = z.object({ folderId: z.string().regex(/^[0-9a-f]{32}$/), path: z.string().min(1).max(4096) }).parse(request.body);
    await backups.helperChoseFolder(idSchema.parse(request.params).id, folder);
    return { data: { ok: true } };
  });

  app.get('/backup-tasks/:id/content', { config: { rateLimit: false } }, async (request, reply) => {
    const { content, sizeBytes } = await backups.helperReads(idSchema.parse(request.params).id);
    return reply.type('application/octet-stream').header('content-length', sizeBytes).send(content);
  });

  app.put('/backup-tasks/:id/content', { config: { rateLimit: false } }, async (request) => {
    await backups.helperSends(idSchema.parse(request.params).id, request.body as Readable);
    return { data: { ok: true } };
  });

  app.post('/backup-tasks/:id/result', async (request) => {
    const result = z.object({ status: z.enum(['done', 'cancelled', 'failed']), message: z.string().max(2000).optional(), removed: z.array(z.string().max(100)).max(200).optional() }).parse(request.body);
    await backups.helperFinished(idSchema.parse(request.params).id, result);
    return { data: { ok: true } };
  });
};
