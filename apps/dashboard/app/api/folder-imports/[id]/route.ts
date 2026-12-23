import { HostingApiError, hostingApi } from '@/lib/hosting-api';
import type { FolderImport } from '@/lib/hosting';

export async function GET(_request: Request, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  if (!/^[0-9a-f-]{36}$/.test(params.id)) {
    return Response.json({ message: 'Not found' }, { status: 404 });
  }
  try {
    return Response.json(await hostingApi<FolderImport>('GET', `/folder-imports/${params.id}`));
  } catch (error) {
    return Response.json({ message: error instanceof Error ? error.message : 'Unavailable' }, { status: error instanceof HostingApiError ? error.status : 500 });
  }
}
