import { hostingFetch } from '@/lib/hosting-api';
import { projectPath } from '@/lib/stream';

/** Everything that can still be read of one version, as a text file. */
export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const { searchParams } = new URL(request.url);
  const service = searchParams.get('service') ?? '';
  const previous = searchParams.get('version') === 'previous';
  const query = new URLSearchParams({ tail: '2000', serviceName: service, ...(previous ? { previous: 'true' } : {}) });
  const answer = await hostingFetch(`${projectPath(id, '/runtime-logs')}?${query}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!answer?.ok) {
    return new Response('The messages could not be loaded.', { status: answer?.status ?? 503 });
  }
  const { data } = await answer.json() as { data: { lines: Array<{ timestamp: string; message: string }> } };
  const name = `${service.replace(/[^a-z0-9-]/g, '')}${previous ? '-version-before' : ''}-messages.txt`;
  return new Response(`${data.lines.map((line) => `${line.timestamp} ${line.message}`).join('\r\n')}\r\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'content-disposition': `attachment; filename="${name}"` } });
}
