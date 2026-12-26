import { hostingFetch } from '@/lib/hosting-api';

/** Everything that is stored about one deployment, as a file. */
export async function GET(request: Request, props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const deployment = new URL(request.url).searchParams.get('deployment') ?? '';
  const answer = await hostingFetch(`/projects/${encodeURIComponent(id)}/deployments/${encodeURIComponent(deployment)}/logs/export`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!answer?.ok) {
    return new Response('The output could not be loaded.', { status: answer?.status ?? 503 });
  }
  const lines = (await answer.text()).split('\n').filter(Boolean).map((line) => {
    const { timestamp, message } = JSON.parse(line) as { timestamp: string; message: string };
    return `${timestamp} ${message}`;
  });
  return new Response(`${lines.join('\r\n')}\r\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': `attachment; filename="build-output-${deployment.slice(0, 8)}.txt"` } });
}
