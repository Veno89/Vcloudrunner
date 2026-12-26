import 'server-only';

import { getDashboardSessionToken } from './dashboard-session';
import type { DeploymentRecord, PlatformOverview, ProjectDatabase } from './hosting';

const apiBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://localhost:4000';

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

/** A request with the session of the person. The answer is passed on as it is. */
export async function hostingFetch(path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const bearer = token ?? await getDashboardSessionToken();
  return fetch(`${apiBaseUrl}/v1${path}`, { cache: 'no-store', ...init, headers: { ...init.headers, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) } });
}

export async function hostingApi<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000, token?: string): Promise<T> {
  let response: Response;
  try {
    response = await hostingFetch(path, {
      method,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs)
    }, token);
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

export function fetchDeployments(projectId: string) {
  return hostingApi<DeploymentRecord[]>('GET', `/projects/${projectId}/deployments`);
}

export function fetchDatabases(projectId: string) {
  return hostingApi<ProjectDatabase[]>('GET', `/projects/${projectId}/databases`);
}
