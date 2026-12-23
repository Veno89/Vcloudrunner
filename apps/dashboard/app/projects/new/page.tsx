import type { Metadata } from 'next';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { loadOverview } from '@/lib/page-data';
import { AddProject } from './add-project';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Add project' };

export default async function NewProjectPage() {
  const { overview, error } = await loadOverview('/projects/new');

  return (
    <PageLayout className="max-w-3xl">
      <PageHeader title="Add project" />
      {overview
        ? <AddProject folderHelperConnected={overview.folderHelperConnected} dockerMemoryBytes={overview.system?.docker.memoryBytes ?? null} />
        : <Notice level="error" title="The server does not answer">{error}</Notice>}
    </PageLayout>
  );
}
