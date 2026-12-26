import { describe, expect, it } from 'vitest';

import { listActiveTokens, type ApiToken } from './api-tokens';

const NOW = Date.parse('2026-12-26T12:00:00Z');
const token = (id: string, values: Partial<ApiToken> = {}): ApiToken => ({
  id, role: 'user', scopes: [], label: null, tokenPreview: '…abcd', createdAt: '2026-12-20T12:00:00Z', expiresAt: null, revokedAt: null, ...values
});

describe('listActiveTokens', () => {
  it('leaves out tokens that were ended or have expired', () => {
    const active = listActiveTokens([
      token('works'), token('ended', { revokedAt: '2026-12-25T12:00:00Z' }), token('expired', { expiresAt: '2026-12-26T11:59:59Z' }), token('later', { expiresAt: '2027-01-01T00:00:00Z' })
    ], NOW);
    expect(active.map(({ id }) => id)).toEqual(['works', 'later']);
  });

  it('shows created tokens before sign-ins, newest first', () => {
    const active = listActiveTokens([
      token('sign-in', { label: 'Dashboard session', createdAt: '2026-12-26T10:00:00Z' }), token('old', { createdAt: '2026-12-01T00:00:00Z' }), token('new', { label: 'Script' })
    ], NOW);
    expect(active.map(({ id, isSignIn }) => [id, isSignIn])).toEqual([['new', false], ['old', false], ['sign-in', true]]);
  });
});
