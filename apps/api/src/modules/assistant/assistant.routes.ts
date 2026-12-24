import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import type { DbClient } from '../../db/client.js';
import { UnauthorizedError } from '../../server/domain-errors.js';
import { requireActor, requireScope } from '../auth/auth-utils.js';
import { ensureFirstAccount } from '../platform/platform-owner.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import type { AssistantService } from './assistant.service.js';

const idSchema = z.object({ id: z.string().uuid() });
const questionSchema = z.object({
  question: z.string().trim().min(1, 'Enter a question').max(4_000, 'The question is too long'),
  projectId: z.string().uuid().optional()
});
const resultSchema = z.object({
  status: z.enum(['done', 'failed']),
  output: z.string().max(500_000).optional(),
  code: z.string().max(64).optional(),
  message: z.string().max(2_000).optional()
});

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

  app.post('/assistant-tasks/:id/result', async (request) => {
    assistant.helperFinished(idSchema.parse(request.params).id, resultSchema.parse(request.body));
    return { data: { ok: true } };
  });
};
