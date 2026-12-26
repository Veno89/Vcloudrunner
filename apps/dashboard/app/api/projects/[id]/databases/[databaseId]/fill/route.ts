import { hostingFetch } from '@/lib/hosting-api';
import { projectPath } from '@/lib/stream';

export async function GET(_request: Request, props: { params: Promise<{ id: string; databaseId: string }> }) {
  const { id, databaseId } = await props.params;
  const answer = await hostingFetch(projectPath(id, `/databases/${encodeURIComponent(databaseId)}/fill`), { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  return answer?.ok ? Response.json(await answer.json()) : Response.json({ message: 'not available' }, { status: 503 });
}
