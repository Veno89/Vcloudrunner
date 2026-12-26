import type { Metadata } from 'next';
import Link from 'next/link';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { describeDatabase } from '@/lib/databases';
import { fetchDatabases } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Databases' };

export default async function DatabasesPage() {
  const { overview, error } = await loadOverview('/databases');
  let failed = false;
  const rows = overview ? (await Promise.all(overview.projects.map(async (project) =>
    (await fetchDatabases(project.id).catch(() => { failed = true; return []; })).map((database) => ({ project, database, state: describeDatabase(database) }))))).flat() : [];

  return (
    <PageLayout>
      <PageHeader title="Databases" description="Every database belongs to a project. Create one on the project page under Storage and databases." />
      {!overview || failed ? <Notice level="error" title={overview ? 'Not all databases could be loaded' : 'The databases could not be loaded'}>{error ?? 'Reload the page in a moment.'}</Notice> : null}
      {!overview || (failed && rows.length === 0) ? null
        : rows.length === 0 ? <Notice title="There are no databases yet">When you add a project that needs PostgreSQL, Vcloudrunner offers to create one.</Notice>
          : (
              <ul className="divide-y rounded-lg border bg-card">
                {rows.map(({ project, database, state }) => (
                  <li key={database.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3">
                    <Link href={`/projects/${project.id}/storage`} className="min-w-40 rounded-sm font-medium hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{project.name}</Link>
                    <span className="min-w-28 text-sm">{database.name}</span>
                    <span className={state.tone === 'good' ? 'text-sm' : 'text-sm text-warning'} title={state.detail}>{state.label}</span>
                    <span className="text-sm text-muted-foreground">PostgreSQL, {database.serviceNames.length > 0 ? `connected to ${database.serviceNames.join(', ')}` : 'not connected'}</span>
                  </li>
                ))}
              </ul>
            )}
    </PageLayout>
  );
}
