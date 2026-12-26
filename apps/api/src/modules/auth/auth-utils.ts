import type { FastifyRequest } from 'fastify';

import { hasScope, type TokenScope } from './auth-scopes.js';
import { requireAuthContext, type AuthContext } from '../../plugins/auth-context.js';
import {
  ForbiddenProjectAccessError,
  ForbiddenTokenScopeError,
  ForbiddenUserAccessError,
  ProjectNotFoundError
} from '../../server/domain-errors.js';
import type { ProjectsService } from '../projects/projects.service.js';

export function requireActor(request: FastifyRequest): AuthContext {
  return requireAuthContext(request);
}

export function assertUserAccess(actor: AuthContext, targetUserId: string) {
  if (actor.role === 'admin') {
    return;
  }

  if (actor.userId !== targetUserId) {
    throw new ForbiddenUserAccessError();
  }
}

export function requireScope(actor: AuthContext, scope: TokenScope) {
  if (actor.role === 'admin') {
    return;
  }

  if (!hasScope(actor.scopes, scope)) {
    throw new ForbiddenTokenScopeError(scope);
  }
}

/** A project belongs to the account that created it. Nobody else can see or change it. */
export async function ensureProjectAccess(
  projectsService: Pick<ProjectsService, 'getProjectById'>,
  input: { projectId: string; actor: AuthContext }
) {
  const project = await projectsService.getProjectById(input.projectId);
  if (!project) {
    throw new ProjectNotFoundError();
  }

  if (input.actor.role !== 'admin' && project.userId !== input.actor.userId) {
    throw new ForbiddenProjectAccessError();
  }

  return project;
}
