import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { and, eq, gt, isNull, or } from 'drizzle-orm';

import type { DbClient } from '../db/client.js';
import { apiTokens } from '../db/schema.js';
import { normalizeTokenScopes, type TokenScope } from '../modules/auth/auth-scopes.js';
import { hashApiToken } from '../modules/api-tokens/token-utils.js';
import { UnauthorizedError } from '../server/domain-errors.js';

export interface AuthContextPluginOptions {
  dbClient: DbClient;
}

export type AuthRole = 'admin' | 'user';

export interface AuthContext {
  userId: string;
  role: AuthRole;
  scopes: TokenScope[];
  /** The token of this request. */
  tokenId?: string;
}

function parseBearerToken(value: string | undefined): string | null {
  return value?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null;
}

const authContextPluginImpl: FastifyPluginAsync<AuthContextPluginOptions> = async (app, options) => {
  async function findActor(token: string): Promise<AuthContext | null> {
    const [row] = await options.dbClient
      .select({ id: apiTokens.id, userId: apiTokens.userId, role: apiTokens.role, scopes: apiTokens.scopes })
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.tokenHash, hashApiToken(token)),
          isNull(apiTokens.revokedAt),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date()))
        )
      )
      .limit(1);

    if (row?.role !== 'admin' && row?.role !== 'user') {
      return null;
    }

    return { userId: row.userId, role: row.role, scopes: normalizeTokenScopes(row.scopes, row.role), tokenId: row.id };
  }

  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (request) => {
    const token = request.url.startsWith('/v1') ? parseBearerToken(request.headers.authorization) : null;
    if (token) {
      request.auth = await findActor(token);
    }
  });
};

export const authContextPlugin = fp(authContextPluginImpl, {
  name: 'auth-context'
});

export function requireAuthContext(request: FastifyRequest): AuthContext {
  if (!request.auth) {
    throw new UnauthorizedError();
  }

  return request.auth;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}
