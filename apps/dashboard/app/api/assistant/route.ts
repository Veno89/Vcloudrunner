import type { AssistantConversation } from '@/lib/assistant';
import { HostingApiError, hostingApi } from '@/lib/hosting-api';

export async function GET() {
  try {
    return Response.json(await hostingApi<AssistantConversation>('GET', '/assistant'));
  } catch (error) {
    return Response.json({ message: error instanceof Error ? error.message : 'Unavailable' }, { status: error instanceof HostingApiError ? error.status : 500 });
  }
}
