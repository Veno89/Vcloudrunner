import assert from 'node:assert/strict';
import test from 'node:test';

import type { AuthContext } from '../../plugins/auth-context.js';
import { ForbiddenProjectAccessError, ProjectNotFoundError } from '../../server/domain-errors.js';
import { ensureProjectAccess } from './auth-utils.js';

const actor = (userId: string, role: AuthContext['role'] = 'user'): AuthContext => ({ userId, role, scopes: [] });
const projects = {
  getProjectById: async (id: string) => (id === 'project-1' ? { id, userId: 'owner' } : undefined)
} as unknown as Parameters<typeof ensureProjectAccess>[0];

test('the owner and administrators can open a project', async () => {
  for (const allowed of [actor('owner'), actor('somebody', 'admin')]) {
    assert.equal((await ensureProjectAccess(projects, { projectId: 'project-1', actor: allowed })).id, 'project-1');
  }
});

test('nobody else can, and a missing project is reported as such', async () => {
  await assert.rejects(ensureProjectAccess(projects, { projectId: 'project-1', actor: actor('somebody') }), ForbiddenProjectAccessError);
  await assert.rejects(ensureProjectAccess(projects, { projectId: 'missing', actor: actor('owner') }), ProjectNotFoundError);
});
