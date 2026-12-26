import type { GitHubRepository } from '@/lib/github';
import { HostingApiError, hostingApi } from '@/lib/hosting-api';

export async function GET(request: Request) {
  const installationId = Number(new URL(request.url).searchParams.get('installationId'));
  if (!Number.isInteger(installationId) || installationId <= 0) {
    return Response.json({ message: 'Not found' }, { status: 404 });
  }

  try {
    return Response.json({ repos: await hostingApi<GitHubRepository[]>('GET', `/github/installations/${installationId}/repos`) });
  } catch (error) {
    return Response.json({ message: 'The repositories could not be loaded.' }, { status: error instanceof HostingApiError ? error.status : 500 });
  }
}
