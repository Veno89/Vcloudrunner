import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

import type { DbClient } from '../db/client.js';
import { apiTokens } from '../db/schema.js';
import { hashApiToken } from '../modules/api-tokens/token-utils.js';

export interface TestToken {
  token: string;
  userId: string;
  role?: 'admin' | 'user';
  scopes?: string[];
}

/** A database that only knows these tokens. They are looked up by their hash, as in the real one. */
export function createTokenDatabase(tokens: TestToken[] = []): DbClient {
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: (condition: SQL) => ({
          limit: async () => {
            const { params } = new PgDialect().sqlToQuery(condition);
            const match = table === apiTokens ? tokens.find((entry) => params.includes(hashApiToken(entry.token))) : undefined;
            return match ? [{ userId: match.userId, role: match.role ?? 'user', scopes: match.scopes ?? null }] : [];
          }
        })
      })
    })
  } as unknown as DbClient;
}
