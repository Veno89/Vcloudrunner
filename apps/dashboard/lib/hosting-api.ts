import 'server-only';

import { buildDashboardAuthHeaders, apiBaseUrl } from '@/lib/api/client';
import type { PlatformOverview } from './hosting';

/** An answer from the API that a person can read as it is. */
export class HostingApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = 'HostingApiError';
  }
}

function describeValidation(details: unknown): string | null {
  const fields = (details as { fieldErrors?: Record<string, string[]>; formErrors?: string[] } | undefined);
  const first = fields?.formErrors?.[0] ?? Object.entries(fields?.fieldErrors ?? {})[0]?.[1]?.[0];
  return first ?? null;
}

export async function hostingApi<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl}/v1${path}`, {
      method,
      headers: await buildDashboardAuthHeaders(body === undefined ? undefined : { 'content-type': 'application/json' }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch {
    throw new HostingApiError(503, 'API_UNAVAILABLE', 'Vcloudrunner does not answer. Start it again from its shortcut.');
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const payload = await response.json().catch(() => null) as { data?: T; code?: string; message?: string; details?: unknown } | null;
  if (!response.ok) {
    throw new HostingApiError(
      response.status,
      payload?.code ?? 'REQUEST_FAILED',
      (payload?.code === 'VALIDATION_ERROR' ? describeValidation(payload.details) : null) ?? payload?.message ?? 'The request could not be completed.'
    );
  }

  return payload?.data as T;
}

export function fetchOverview(projectId?: string) {
  return hostingApi<PlatformOverview>('GET', `/overview${projectId ? `?projectId=${projectId}` : ''}`);
}
