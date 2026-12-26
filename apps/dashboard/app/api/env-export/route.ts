import { type NextRequest } from 'next/server';
import { hostingFetch } from '@/lib/hosting-api';

export async function GET(request: NextRequest) {
  const projectId = request.nextUrl.searchParams.get('projectId') ?? '';
  const response = await hostingFetch(`/projects/${encodeURIComponent(projectId)}/environment-variables/export`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!response?.ok) {
    return new Response('The settings could not be exported. Go back and try again.', { status: response?.status ?? 503 });
  }

  return new Response(await response.text(), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename=".env"', 'cache-control': 'no-store' }
  });
}
