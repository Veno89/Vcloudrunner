import 'server-only';

import { cache } from 'react';

import { hostingApi } from './hosting-api';

export interface Viewer {
  userId: string;
  role: 'admin' | 'user';
  user: { id: string; name: string; email: string } | null;
}

/** Who is signed in. Repeated calls while rendering one page share a single request. */
export const loadViewer = cache(() => hostingApi<Viewer>('GET', '/auth/me', undefined, 10_000).catch(() => null));
