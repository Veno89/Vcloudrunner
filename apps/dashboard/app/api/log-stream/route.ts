import { type NextRequest } from 'next/server';
import { hostingFetch } from '@/lib/hosting-api';

/** Passes new lines of a deployment on, for as long as the page is open. */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const path = `/projects/${encodeURIComponent(searchParams.get('projectId') ?? '')}/deployments/${encodeURIComponent(searchParams.get('deploymentId') ?? '')}/logs/stream`;
  const after = searchParams.get('after');
  const response = await hostingFetch(after ? `${path}?${new URLSearchParams({ after })}` : path, { signal: request.signal }).catch(() => null);
  if (!response?.ok || !response.body) {
    return new Response('The messages could not be loaded.', { status: response && !response.ok ? response.status : 503 });
  }

  return new Response(response.body, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' }
  });
}
