import type { FastifyInstance, FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../db/client.js';
import { AssistantTaskNotFoundError, UnauthorizedError } from '../../server/domain-errors.js';
import { requireActor, requireScope } from '../auth/auth-utils.js';
import { ensureFirstAccount } from '../platform/platform-owner.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import { ActionNotPossibleError, type PlatformCall } from './assistant-actions.js';
import type { AssistantService } from './assistant.service.js';

const idSchema = z.object({ id: z.string().uuid() });
const questionSchema = z.object({
  question: z.string().trim().min(1, 'Enter a question').max(4_000, 'The question is too long'),
  projectId: z.string().uuid().optional(),
  includeCode: z.boolean().optional(),
  timeZone: z.string().max(64).refine((value) => {
    try { return Boolean(new Intl.DateTimeFormat('en', { timeZone: value })); } catch { return false; }
  }, 'This time zone is not known').optional()
});
const resultSchema = z.object({
  status: z.enum(['done', 'failed']),
  output: z.string().max(500_000).optional(),
  files: z.array(z.object({ path: z.string().min(1).max(1_000), before: z.string().nullable(), after: z.string() })).max(100).optional(),
  refusedFiles: z.array(z.string().max(1_000)).max(20).optional(),
  code: z.string().max(64).optional(),
  message: z.string().max(2_000).optional()
});

/** Contains changed files, before and after. International text takes six characters for each letter. */
const RESULT_BYTES = 16 * 1024 * 1024;

function describeProblem(answer: { code?: string; message?: string; details?: { formErrors?: string[]; fieldErrors?: Record<string, string[]> } } | null) {
  const validation = answer?.code === 'VALIDATION_ERROR' ? answer.details?.formErrors?.[0] ?? Object.values(answer.details?.fieldErrors ?? {})[0]?.[0] : undefined;
  return validation ?? answer?.message ?? 'The request could not be completed.';
}

/** Sends a confirmed step through the ordinary routes, as the person who confirmed it. All their checks apply. */
function createPlatformCall(app: FastifyInstance, request: FastifyRequest): PlatformCall {
  const headers = Object.fromEntries(['authorization', 'x-user-id'].flatMap((name) => typeof request.headers[name] === 'string' ? [[name, request.headers[name]]] : []));
  return async <T>(method: Parameters<PlatformCall>[0], path: string, body?: unknown) => {
    const response = await app.inject({ method, url: `${app.prefix}${path}`, headers, remoteAddress: request.ip, ...(body === undefined ? {} : { payload: body as object }) });
    if (response.statusCode === 204) return undefined as T;
    let answer = null;
    try { answer = response.json(); } catch { /* Explained below. */ }
    if (response.statusCode >= 400) throw new ActionNotPossibleError(describeProblem(answer));
    return (answer as { data: T }).data;
  };
}

/** The assistant uses the Claude plan of one person, so nobody else may ask, not even an administrator. */
export const createAssistantRoutes = ({ db, assistant }: { db: DbClient; assistant: AssistantService }): FastifyPluginAsync => async (app) => {
  const requireOwner = async (request: FastifyRequest) => {
    const actor = requireActor(request);
    for (const scope of ['projects:read', 'deployments:read', 'logs:read'] as const) {
      requireScope(actor, scope);
    }
    await ensureFirstAccount(db, actor);
    return actor;
  };

  app.get('/assistant', async (request) => {
    await requireOwner(request);
    return { data: assistant.read() };
  });

  app.post('/assistant/questions', async (request, reply) => {
    const actor = await requireOwner(request);
    return reply.code(202).send({ data: await assistant.ask({ userId: actor.userId, ...questionSchema.parse(request.body) }) });
  });

  app.post('/assistant/actions/:id/run', async (request) => {
    await requireOwner(request);
    const { value } = z.object({ value: z.string().max(5_000).optional() }).parse(request.body ?? {});
    return { data: await assistant.runAction(idSchema.parse(request.params).id, createPlatformCall(app, request), value) };
  });

  app.post('/assistant/actions/:id/dismiss', async (request) => {
    await requireOwner(request);
    return { data: assistant.dismissAction(idSchema.parse(request.params).id) };
  });

  app.post('/assistant/actions/:id/undo', async (request) => {
    await requireOwner(request);
    return { data: assistant.undoAction(idSchema.parse(request.params).id) };
  });

  app.delete('/assistant', async (request, reply) => {
    await requireOwner(request);
    assistant.clear();
    return reply.code(204).send();
  });
};

/** Used by the folder helper, which runs Claude Code on the computer itself. */
export const createAssistantHelperRoutes = ({ agent, assistant }: { agent: HostAgentService; assistant: AssistantService }): FastifyPluginAsync => async (app) => {
  app.addHook('onRequest', async (request) => {
    if (!agent.authenticate(request.headers.authorization)) throw new UnauthorizedError();
    agent.touch();
  });

  app.get('/assistant-tasks/:id/prompt', async (request, reply) =>
    reply.type('text/plain; charset=utf-8').send(assistant.helperReads(idSchema.parse(request.params).id)));

  app.get('/assistant-tasks/:id', async (request) => {
    if (!assistant.isWanted(idSchema.parse(request.params).id)) throw new AssistantTaskNotFoundError();
    return { data: { ok: true } };
  });

  app.post('/assistant-tasks/:id/result', { bodyLimit: RESULT_BYTES }, async (request) => {
    assistant.helperFinished(idSchema.parse(request.params).id, resultSchema.parse(request.body));
    return { data: { ok: true } };
  });

  app.post('/assistant-changes/:id/result', async (request) => {
    assistant.helperChangedFiles(idSchema.parse(request.params).id, resultSchema.parse(request.body));
    return { data: { ok: true } };
  });
};
