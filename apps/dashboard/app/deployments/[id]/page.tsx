import Link from '@/components/link';
import { ChevronLeft } from 'lucide-react';

import { AutoRefresh } from '@/components/auto-refresh';
import { CancelDeploymentButton } from '@/components/cancel-deployment-button';
import { DeploymentProgress } from '@/components/deployment-progress';
import { FailurePanel } from '@/components/failure-panel';
import { KeepLast } from '@/components/keep-last';
import { LogLines } from '@/components/log-lines';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { loadDeployment, type DeploymentView } from '@/lib/deployment-data';
import { formatAgo } from '@/lib/format';
import type { DeploymentSummary } from '@/lib/hosting';

export const dynamic = 'force-dynamic';

const TITLES = { queued: 'Waiting to start', building: 'Deployment in progress', running: 'Current version', stopped: 'Stopped version', superseded: 'Earlier version', failed: 'Failed deployment' } as const;

export default async function DeploymentPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { view, error } = await loadDeployment(params.id);
  const active = view ? isActive(view) : true;

  return (
    <PageLayout>
      <KeepLast problem={view ? null : { title: 'The deployment could not be loaded', detail: error }}>{view ? <Deployment {...view} /> : null}</KeepLast>
      {active ? <AutoRefresh seconds={2} /> : null}
    </PageLayout>
  );
}

function isActive({ deployment }: DeploymentView) {
  return deployment.status === 'queued' || deployment.status === 'building';
}

function Deployment({ deployment, project, logs }: DeploymentView) {
  const active = isActive({ deployment, project, logs });
  const service = project.services.find((item) => item.name === (deployment.serviceName ?? 'app'));
  const summary: DeploymentSummary = {
    id: deployment.id, status: deployment.status, stage: deployment.stage ?? null, createdAt: deployment.createdAt, startedAt: deployment.startedAt ?? null,
    finishedAt: deployment.finishedAt ?? null, errorCode: deployment.errorCode ?? null, errorMessage: deployment.errorMessage ?? null, canRollBack: false
  };

  return (
    <div className="space-y-6">
      <Link href={`/projects/${project.id}`} className="inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronLeft className="h-4 w-4" />{project.name}</Link>
      <PageHeader title={TITLES[deployment.status]} description={`${project.services.length > 1 ? `${deployment.serviceName}, ` : ''}started ${formatAgo(deployment.createdAt)}`} actions={active ? <CancelDeploymentButton projectId={project.id} deploymentId={deployment.id} /> : null} />
      {active ? <div className="rounded-lg border bg-card px-5 py-4"><DeploymentProgress deployment={summary} /></div> : null}
      {deployment.status === 'failed' ? <FailurePanel project={project} deployment={summary} output={logs.slice(-60).map((line) => line.message)} previousVersionRuns={service?.current?.status === 'running'} /> : null}
      <section aria-labelledby="output" className="space-y-2.5">
        <h2 id="output" className="text-sm font-semibold">Build output</h2>
        <LogLines label="Build output" lines={logs} empty={active ? 'The first messages appear in a moment.' : 'Nothing was written. Old output is removed after two weeks.'} download={`/api/projects/${project.id}/build-output?deployment=${deployment.id}`} />
      </section>
    </div>
  );
}
