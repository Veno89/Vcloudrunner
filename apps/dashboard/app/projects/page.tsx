import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus } from 'lucide-react';

import { AutoRefresh } from '@/components/auto-refresh';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { ProjectList } from '@/components/project-list';
import { Button } from '@/components/ui/button';
import { isInProgress } from '@/lib/app-state';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Projects' };

export default async function ProjectsPage() {
  const { overview, error } = await loadOverview('/projects');

  return (
    <PageLayout>
      <PageHeader title="Projects" actions={<Button asChild><Link href="/projects/new"><Plus className="h-4 w-4" />Add project</Link></Button>} />
      {!overview ? <Notice level="error" title="The projects could not be loaded">{error}</Notice>
        : overview.projects.length === 0 ? <Notice title="There are no projects yet">Add a folder, a Git repository or a Docker image to host your first application.</Notice>
          : <ProjectList projects={overview.projects} />}
      <AutoRefresh seconds={overview?.projects.some((project) => project.services.some(isInProgress)) ? 3 : 15} />
    </PageLayout>
  );
}
