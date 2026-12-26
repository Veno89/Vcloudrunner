import { hostingFetch } from '@/lib/hosting-api';
import { projectPath } from '@/lib/stream';

export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const answer = await hostingFetch(projectPath(id, '/files', request, ['service', 'volume', 'path']), { signal: AbortSignal.timeout(60_000) }).catch(() => null);
  const body = await answer?.json().catch(() => null) as { message?: string } | null;
  return answer?.ok ? Response.json(body) : Response.json({ message: body?.message ?? 'The files could not be loaded.' }, { status: answer?.status ?? 503 });
}
