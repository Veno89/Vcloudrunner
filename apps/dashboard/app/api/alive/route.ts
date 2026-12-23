export const dynamic = 'force-static';

/** Used by the container health check. Says nothing about the API or the worker. */
export function GET() {
  return Response.json({ status: 'ok' });
}
