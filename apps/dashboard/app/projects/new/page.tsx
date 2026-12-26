import type { Metadata } from 'next';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { readCapacity } from '@/lib/capacity';
import { loadGitHub } from '@/lib/github';
import { loadOverview } from '@/lib/page-data';
import { AddProject } from './add-project';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Add application' };

export default async function NewProjectPage() {
  const [{ overview, error }, github] = await Promise.all([
    loadOverview('/projects/new'),
    loadGitHub()
  ]);

  return (
    <PageLayout className="max-w-3xl">
      <PageHeader title="Add application" />
      {overview
        ? <AddProject folderHelperConnected={overview.folderHelperConnected} capacity={readCapacity(overview)} github={github} />
        : <Notice level="error" title="The server does not answer">{error}</Notice>}
    </PageLayout>
  );
}
