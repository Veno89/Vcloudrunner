import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, violatesConstraint } from '../../db/errors.js';
import { apiTokens, users } from '../../db/schema.js';
import type { AuthContext } from '../../plugins/auth-context.js';
import {
  EmailAlreadyRegisteredError,
  InvalidCredentialsError,
  RegistrationClosedError,
  UserEmailTakenError
} from '../../server/domain-errors.js';
import { normalizeTokenScopes } from '../auth/auth-scopes.js';
import { getTokenLast4, hashApiToken } from '../api-tokens/token-utils.js';
import { hashPassword, verifyPassword } from './password-utils.js';

export interface AuthViewer {
  userId: string;
  role: AuthContext['role'];
  scopes: AuthContext['scopes'];
  user: {
    id: string;
    name: string;
    email: string;
  } | null;
}

export interface UpsertViewerProfileInput {
  name: string;
  email: string;
}

export interface RegisterInput {
  name: string;
  email: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface AuthSessionResult {
  token: string;
  viewer: AuthViewer;
}

const REGISTRATION_LOCK_ID = 7_032_027;
const SESSION_TOKEN_EXPIRY_DAYS = 30;
const SESSION_TOKEN_LABEL = 'Dashboard session';

function toViewerUser(
  user: {
    id: string;
    name: string;
    email: string;
  } | null
): AuthViewer['user'] {
  return user
    ? {
        id: user.id,
        name: user.name,
        email: user.email
      }
    : null;
}

function normalizeEmailAddress(email: string) {
  return email.trim().toLowerCase();
}

function buildViewer(actor: AuthContext, user: AuthViewer['user']): AuthViewer {
  return { userId: actor.userId, role: actor.role, scopes: actor.scopes, user };
}

export class AuthService {
  constructor(private readonly dbClient: DbClient) {}

  async getViewer(actor: AuthContext): Promise<AuthViewer> {
    const result = await this.dbClient
      .select({
        id: users.id,
        name: users.name,
        email: users.email
      })
      .from(users)
      .where(eq(users.id, actor.userId))
      .limit(1);

    const user = toViewerUser(result[0] ?? null);

    return buildViewer(actor, user);
  }

  async upsertViewerProfile(
    actor: AuthContext,
    input: UpsertViewerProfileInput
  ): Promise<AuthViewer> {
    try {
      const email = normalizeEmailAddress(input.email);
      const [user] = await this.dbClient
        .insert(users)
        .values({ id: actor.userId, name: input.name, email })
        .onConflictDoUpdate({ target: users.id, set: { name: input.name, email, updatedAt: new Date() } })
        .returning();

      return buildViewer(actor, toViewerUser(user ?? null));
    } catch (error) {
      if (violatesConstraint(error, UNIQUE_VIOLATION, 'users_email_unique')) {
        throw new UserEmailTakenError();
      }

      throw error;
    }
  }

  /** The first account owns the server. Later sign-ups are closed unless they are enabled. */
  async isRegistrationOpen(): Promise<boolean> {
    if (env.ALLOW_REGISTRATION) {
      return true;
    }

    const existing = await this.dbClient.select({ id: users.id }).from(users).limit(1);
    return existing.length === 0;
  }

  async register(input: RegisterInput): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmailAddress(input.email);
    const passwordHash = await hashPassword(input.password);

    try {
      const user = await this.dbClient.transaction(async (tx) => {
        // Two sign-ups at the same moment must not both become the owner.
        await tx.execute(sql`select pg_advisory_xact_lock(${REGISTRATION_LOCK_ID})`);
        const existing = await tx.select({ id: users.id }).from(users).limit(1);
        if (existing.length > 0 && !env.ALLOW_REGISTRATION) {
          throw new RegistrationClosedError();
        }

        const [created] = await tx
          .insert(users)
          .values({
            email: normalizedEmail,
            name: input.name,
            passwordHash
          })
          .returning();
        return created!;
      });

      const sessionToken = await this.createSessionToken(user.id);

      const actor: AuthContext = {
        userId: user.id,
        role: 'user',
        scopes: normalizeTokenScopes(undefined, 'user')
      };

      return {
        token: sessionToken,
        viewer: buildViewer(actor, toViewerUser(user))
      };
    } catch (error) {
      if (violatesConstraint(error, UNIQUE_VIOLATION, 'users_email_unique')) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
  }

  async login(input: LoginInput): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmailAddress(input.email);

    const result = await this.dbClient
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        passwordHash: users.passwordHash
      })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    const user = result[0];
    if (!user || !user.passwordHash) {
      throw new InvalidCredentialsError();
    }

    const valid = await verifyPassword(input.password, user.passwordHash);
    if (!valid) {
      throw new InvalidCredentialsError();
    }

    const sessionToken = await this.createSessionToken(user.id);

    const actor: AuthContext = {
      userId: user.id,
      role: 'user',
      scopes: normalizeTokenScopes(undefined, 'user')
    };

    return {
      token: sessionToken,
      viewer: buildViewer(actor, toViewerUser(user))
    };
  }

  async changePassword(actor: AuthContext, input: ChangePasswordInput): Promise<void> {
    const result = await this.dbClient
      .select({ passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.id, actor.userId))
      .limit(1);

    const user = result[0];
    if (!user || !user.passwordHash) {
      throw new InvalidCredentialsError();
    }

    const valid = await verifyPassword(input.currentPassword, user.passwordHash);
    if (!valid) {
      throw new InvalidCredentialsError();
    }

    const newHash = await hashPassword(input.newPassword);

    await this.dbClient.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash: newHash, updatedAt: new Date() }).where(eq(users.id, actor.userId));
      // Whoever knew the old password may be signed in somewhere. Only this browser stays signed in.
      await tx.update(apiTokens).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(
        eq(apiTokens.userId, actor.userId), eq(apiTokens.label, SESSION_TOKEN_LABEL), isNull(apiTokens.revokedAt),
        ...(actor.tokenId ? [ne(apiTokens.id, actor.tokenId)] : [])
      ));
    });
  }

  /** Ends the sign-in itself, so a copy of its cookie is worthless. Tokens that a person made stay valid. */
  async signOut(actor: AuthContext): Promise<void> {
    if (!actor.tokenId) return;
    await this.dbClient.update(apiTokens).set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(apiTokens.id, actor.tokenId), eq(apiTokens.userId, actor.userId), eq(apiTokens.label, SESSION_TOKEN_LABEL), isNull(apiTokens.revokedAt)));
  }

  private async createSessionToken(userId: string): Promise<string> {
    const plaintextToken = randomBytes(32).toString('hex');
    const tokenHash = hashApiToken(plaintextToken);
    const tokenLast4 = getTokenLast4(plaintextToken);
    const scopes = normalizeTokenScopes(undefined, 'user');
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + SESSION_TOKEN_EXPIRY_DAYS);

    await this.dbClient.insert(apiTokens).values({
      userId,
      tokenHash,
      tokenLast4,
      role: 'user',
      scopes,
      label: SESSION_TOKEN_LABEL,
      expiresAt
    });

    return plaintextToken;
  }
}
