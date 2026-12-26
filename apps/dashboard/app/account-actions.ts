'use server';

import { loadViewer } from '@/lib/account';
import { runAction, type ActionResult } from '@/lib/action-result';
import { hostingApi } from '@/lib/hosting-api';

export async function saveProfile(name: string, email: string) {
  return runAction(() => hostingApi<unknown>('PUT', '/auth/me/profile', { name, email }));
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<ActionResult<unknown>> {
  const result = await runAction(() => hostingApi<unknown>('POST', '/auth/me/change-password', { currentPassword, newPassword }));
  return !result.ok && result.code === 'INVALID_CREDENTIALS' ? { ...result, message: 'The current password is not correct.' } : result;
}

async function ownTokens(path = '') {
  const viewer = await loadViewer();
  return `/users/${viewer?.userId ?? 'unknown'}/api-tokens${path}`;
}

/** Returns the token itself. It is shown once and cannot be read again. */
export async function createToken(input: { label: string; role: 'admin' | 'user'; scopes: string[]; expiresAt: string | null }) {
  return runAction(async () => (await hostingApi<{ token: string }>('POST', await ownTokens(), {
    role: input.role,
    ...(input.label ? { label: input.label } : {}),
    ...(input.scopes.length > 0 ? { scopes: input.scopes } : {}),
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {})
  })).token);
}

export async function replaceToken(id: string) {
  return runAction(async () => (await hostingApi<{ token: string }>('POST', await ownTokens(`/${id}/rotate`), {})).token);
}

export async function endToken(id: string) {
  return runAction(async () => hostingApi<unknown>('DELETE', await ownTokens(`/${id}`)));
}
