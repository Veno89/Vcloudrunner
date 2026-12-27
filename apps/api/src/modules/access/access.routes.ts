import { ACCESS_PAGE_PATH, accessCookieName } from '@vcloudrunner/shared-types';
import { deriveAccessToken } from '@vcloudrunner/shared-types/sealed';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { projects } from '../../db/schema.js';
import { verifyPassword } from '../auth/password-utils.js';
import { AttemptLimit, visitorOf } from './attempt-limit.js';

const REMEMBER_SECONDS = 90 * 24 * 60 * 60;
const paramsSchema = z.object({ projectId: z.guid() });

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** Only addresses of the application itself. Everything else could lead visitors to another website. */
export function safeTarget(value: string | undefined): string {
  return value && /^\/(?![/\\])[^\\\s]*$/.test(value) && value.length <= 2_000 && !value.startsWith(ACCESS_PAGE_PATH) ? value : '/';
}

function renderPage(input: { name: string; target: string; problem?: string }) {
  const name = escapeHtml(input.name);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${name}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0f14;color:#e6edf3;font:16px/1.5 system-ui,sans-serif}form{width:min(20rem,calc(100vw - 3rem))}h1{font-size:1.25rem;margin:0 0 1rem}label{display:block;font-size:.875rem;color:#9fb0c0;margin-bottom:.35rem}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.6rem .75rem;border-radius:.4rem}input{border:1px solid #33414f;background:#111820;color:inherit}button{margin-top:.75rem;border:0;background:#5eb1f5;color:#06121d;font-weight:600;cursor:pointer}input:focus-visible,button:focus-visible{outline:2px solid #9fd0fa;outline-offset:2px}p{color:#ff9b8f;margin:.6rem 0 0;font-size:.9rem}</style>
<form method="post" action="${ACCESS_PAGE_PATH}"><h1>${name}</h1><input type="hidden" name="to" value="${escapeHtml(input.target)}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus>${input.problem ? `<p role="alert">${escapeHtml(input.problem)}</p>` : ''}<button>Open</button></form></html>`;
}

/** Reached through the proxy, by visitors of an application that has a password in front of it. */
export const createAccessRoutes = ({ db }: { db: DbClient }): FastifyPluginAsync => async (app) => {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 8_192 }, (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  app.addHook('onSend', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    reply.header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  });

  const find = async (request: FastifyRequest) => {
    const { projectId } = paramsSchema.parse(request.params);
    return await db.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { id: true, name: true, accessPasswordHash: true } }) ?? null;
  };

  app.get('/:projectId', async (request, reply) => {
    const project = await find(request);
    if (!project?.accessPasswordHash) {
      return reply.code(404).type('text/plain').send('Not found');
    }
    return reply.code(401).type('text/html; charset=utf-8').send(renderPage({ name: project.name, target: safeTarget(request.headers['x-vcloudrunner-target']?.toString()) }));
  });

  // Per visitor, so that somebody who guesses does not lock out everybody else. And for all together, because
  // many computers can guess at once, and every check of a password is slow on purpose.
  const perVisitor = new AttemptLimit(10);
  const together = new AttemptLimit(60);

  app.post('/:projectId', async (request, reply) => {
    const project = await find(request);
    const { password, to } = z.object({ password: z.string().max(200).default(''), to: z.string().optional() }).parse(request.body ?? {});
    if (!project?.accessPasswordHash) {
      return reply.code(303).header('location', '/').send();
    }
    const target = safeTarget(to);
    if (!perVisitor.allows(`${project.id} ${visitorOf(request.ip)}`) || !together.allows(project.id)) {
      return reply.code(429).header('retry-after', '60').type('text/html; charset=utf-8').send(renderPage({ name: project.name, target, problem: 'There were too many attempts. Wait a minute, then try again.' }));
    }
    if (!await verifyPassword(password, project.accessPasswordHash)) {
      return reply.code(401).type('text/html; charset=utf-8').send(renderPage({ name: project.name, target, problem: 'This is not the right password.' }));
    }
    // The tunnel says how the visitor came. At home there is no encryption, and such a cookie would be refused.
    const secure = /"scheme"\s*:\s*"https"/.test(request.headers['cf-visitor']?.toString() ?? '') ? '; Secure' : '';
    return reply.code(303)
      .header('set-cookie', `${accessCookieName(project.id)}=${deriveAccessToken(env.ENCRYPTION_KEY, project.id, project.accessPasswordHash)}; Path=/; Max-Age=${REMEMBER_SECONDS}; HttpOnly; SameSite=Lax${secure}`)
      .header('location', target).send();
  });
};
