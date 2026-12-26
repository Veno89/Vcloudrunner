import type { NextRequest } from 'next/server';

import { HostingApiError, hostingApi } from '@/lib/hosting-api';

export async function GET(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if (!/^[0-9a-f-]{36}$/.test(params.id)) {
    return Response.json({ message: 'Not found' }, { status: 404 });
  }
  const query = new URLSearchParams({ tail: request.nextUrl.searchParams.get('tail') ?? '300' });
  const service = request.nextUrl.searchParams.get('service');
  if (service) {
    query.set('serviceName', service);
  }
  if (request.nextUrl.searchParams.get('version') === 'previous') {
    query.set('previous', 'true');
  }
  try {
    return Response.json(await hostingApi('GET', `/projects/${params.id}/runtime-logs?${query}`));
  } catch (error) {
    return Response.json({ message: error instanceof Error ? error.message : 'Unavailable' }, { status: error instanceof HostingApiError ? error.status : 500 });
  }
}
