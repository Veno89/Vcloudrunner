import Link from '@/components/link';
import { redirect } from 'next/navigation';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { hostingApi } from '@/lib/hosting-api';

/** GitHub leads back here after its App was installed. */
export default async function GitHubCallbackPage(props: { searchParams: Promise<{ installation_id?: string }> }) {
  const installationId = Number((await props.searchParams).installation_id);
  const connected = Number.isInteger(installationId) && installationId > 0
    && await hostingApi('POST', '/github/installations/callback', { installationId }).then(() => true, () => false);
  if (connected) {
    redirect('/projects/new');
  }

  return (
    <PageLayout className="max-w-3xl">
      <PageHeader title="GitHub" />
      <Notice level="error" title="GitHub could not be connected" actions={<Button asChild size="sm" variant="outline"><Link href="/settings">Back to settings</Link></Button>}>Open Settings and choose Connect GitHub again.</Notice>
    </PageLayout>
  );
}
