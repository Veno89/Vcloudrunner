import Link from 'next/link';
import { FolderOpen, Plus } from 'lucide-react';

import { AutoRefresh } from '@/components/auto-refresh';
import { CapacityFacts, CapacityStrip } from '@/components/capacity-strip';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { ProjectList } from '@/components/project-list';
import { Button } from '@/components/ui/button';
import { describeStatus, getProjectStatus, hasFailedUpdate, needsAttention } from '@/lib/app-state';
import type { BackupSummary } from '@/lib/backups';
import type { PlatformOverview } from '@/lib/hosting';
import { hostingApi } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';

function summarize(overview: PlatformOverview): string {
  if (!overview.system) {
    return 'Docker or the deployment service does not answer.';
  }
  const running = overview.projects.filter((project) => ['running', 'updating'].includes(getProjectStatus(project).key)).length;
  const attention = overview.projects.filter(needsAttention).length;
  const applications = `${running} of ${overview.projects.length} ${overview.projects.length === 1 ? 'application' : 'applications'} running`;
  if (attention > 0) {
    return `${applications}, ${attention} ${attention === 1 ? 'needs' : 'need'} attention`;
  }
  return overview.folderHelperConnected ? `Everything works. ${applications}.` : `${applications}.`;
}

export default async function OverviewPage() {
  const [{ overview, error }, backups] = await Promise.all([loadOverview('/'), hostingApi<BackupSummary>('GET', '/backups/summary').catch(() => null)]);
  if (!overview) {
    return (
      <PageLayout>
        <PageHeader title="Overview" />
        <Notice level="error" title="The server does not answer">{error} If that does not help, open the Vcloudrunner menu and choose Repair.</Notice>
        <AutoRefresh seconds={5} />
      </PageLayout>
    );
  }

  const attention = overview.projects.filter(needsAttention);
  const inProgress = overview.projects.some((project) => ['building', 'updating', 'starting'].includes(getProjectStatus(project).key));
  const freeDisk = overview.host?.diskFreeBytes ?? overview.system?.disk?.freeBytes ?? null;

  return (
    <PageLayout className="space-y-8">
      <PageHeader
        title="Overview"
        description={overview.projects.length > 0 || !overview.system ? summarize(overview) : 'The server works. Add your first project to get started.'}
        actions={<Button asChild><Link href="/projects/new"><Plus className="h-4 w-4" />Add project</Link></Button>}
      />

      {!overview.system ? (
        <Notice level="error" title="Applications cannot be controlled right now">
          Check that Docker Desktop is running. If it is, open the Vcloudrunner menu and choose Restart.
        </Notice>
      ) : null}
      {overview.system && !overview.folderHelperConnected && overview.projects.length > 0 ? (
        <Notice level="warning" title="The folder helper is not running">
          Your applications keep running, but updates from a folder, copies of backups and notifications do not work. Double-click Vcloudrunner on the desktop of this computer.
        </Notice>
      ) : null}
      {freeDisk !== null && freeDisk < 10 * 1024 ** 3 ? (
        <Notice level="warning" title="Little disk space is left" actions={<Button asChild size="sm" variant="outline"><Link href="/settings/storage">Show what uses it</Link></Button>}>Deployments may fail. Free up space on this computer, or delete projects you no longer need.</Notice>
      ) : null}

      {backups?.problem ? (
        <Notice level="error" title="Your data is not backed up" actions={<Button asChild size="sm" variant="outline"><Link href="/backups">Open backups</Link></Button>}>{backups.problem}</Notice>
      ) : backups && !backups.lastSuccessAt && overview.projects.length > 0 ? (
        <Notice title="There is no backup yet" actions={<Button asChild size="sm" variant="outline"><Link href="/backups">Set up backups</Link></Button>}>Databases and files of your applications only exist on this computer.</Notice>
      ) : null}

      {overview.projects.length === 0 ? <FirstProject /> : (
        <>
          <div className="space-y-5">
            <CapacityStrip overview={overview} />
            <CapacityFacts overview={overview} />
          </div>

          {attention.length > 0 ? (
            <section aria-labelledby="attention" className="space-y-2.5">
              <h2 id="attention" className="text-sm font-semibold">Needs attention</h2>
              {attention.map((project) => {
                const failedUpdate = project.services.some(hasFailedUpdate);
                const status = getProjectStatus(project);
                return (
                  <Notice
                    key={project.id}
                    level={failedUpdate && status.key === 'running' ? 'warning' : 'error'}
                    title={failedUpdate && status.key === 'running' ? `The last update of ${project.name} failed` : `${project.name}: ${status.label.toLowerCase()}`}
                    actions={<Button asChild size="sm" variant="outline"><Link href={`/projects/${project.id}`}>See what to do</Link></Button>}
                  >
                    {failedUpdate && status.key === 'running' ? 'The previous version is still running.' : describeStatus(status.key).explanation}
                  </Notice>
                );
              })}
            </section>
          ) : null}

          <section aria-labelledby="applications" className="space-y-2.5">
            <h2 id="applications" className="text-sm font-semibold">Applications</h2>
            <ProjectList projects={overview.projects} />
          </section>
        </>
      )}
      <AutoRefresh seconds={inProgress ? 3 : 15} />
    </PageLayout>
  );
}

function FirstProject() {
  return (
    <section className="flex flex-col items-start gap-4 rounded-lg border bg-card px-6 py-8 sm:px-8">
      <FolderOpen className="h-8 w-8 text-primary" aria-hidden="true" />
      <div className="max-w-prose space-y-1">
        <h2 className="text-lg font-semibold">Deploy a folder from this computer</h2>
        <p className="text-muted-foreground">Choose the folder of a website, app or game. Vcloudrunner works out how to run it and shows you a summary before anything starts. Your folder is only read, never changed.</p>
      </div>
      <Button asChild size="lg"><Link href="/projects/new">Add project</Link></Button>
    </section>
  );
}
