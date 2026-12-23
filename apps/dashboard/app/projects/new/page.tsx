import type { Metadata } from 'next';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { fetchGitHubInstallUrl, fetchGitHubInstallations, fetchGitHubStatus } from '@/lib/api/github';
import { readCapacity } from '@/lib/capacity';
import { loadOverview } from '@/lib/page-data';
import { AddProject } from './add-project';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Add project' };

export default async function NewProjectPage() {
  const [{ overview, error }, github] = await Promise.all([
    loadOverview('/projects/new'),
    (async () => {
      const { configured } = await fetchGitHubStatus();
      return configured ? { installations: await fetchGitHubInstallations(), installUrl: await fetchGitHubInstallUrl() } : null;
    })().catch(() => null)
  ]);

  return (
    <PageLayout className="max-w-3xl">
      <PageHeader title="Add project" />
      {overview
        ? <AddProject folderHelperConnected={overview.folderHelperConnected} capacity={readCapacity(overview)} github={github} />
        : <Notice level="error" title="The server does not answer">{error}</Notice>}
    </PageLayout>
  );
}
