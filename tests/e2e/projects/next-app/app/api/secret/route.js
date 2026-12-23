export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ hasSecret: (process.env.SESSION_SECRET ?? '').length >= 32 });
}
