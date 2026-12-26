import Link from '@/components/link';
import { FolderOpen, GitBranch, Package } from 'lucide-react';

import { controlProject } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { CopyButton } from '@/components/copy-button';
import { DeploymentProgress } from '@/components/deployment-progress';
import { FailurePanel } from '@/components/failure-panel';
import { KeepLast } from '@/components/keep-last';
import { Notice } from '@/components/notice';
import { ResourceHistory } from '@/components/resource-history';
import { ServiceMenu } from '@/components/service-menu';
import { StatusIndicator } from '@/components/status-indicator';
import { Button } from '@/components/ui/button';
import { getProjectStatus, getServiceStatus, hasFailedUpdate, isInProgress } from '@/lib/app-state';
import { formatAgo, formatBytes, formatPercent } from '@/lib/format';
import type { HostedProject, HostedService } from '@/lib/hosting';
import { hostingApi } from '@/lib/hosting-api';
import type { ResourceSample } from '@/lib/resource-series';
import { fetchLatestDeploymentLogs } from '@/lib/logs-data';
import { loadProject } from '@/lib/project-data';
import { cn } from '@/lib/utils';

export const dynamic = 'force-dynamic';

const FAILURE_LINES = 60;

async function lastOutput(projectId: string, deploymentId: string): Promise<string[]> {
  const logs = await fetchLatestDeploymentLogs(projectId, deploymentId, FAILURE_LINES).catch(() => []);
  return logs.map((line) => line.message);
}

export default async function ProjectOverviewPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { project } = await loadProject(params.id);
  if (!project) {
    return <KeepLast quiet problem={{ title: 'The project could not be loaded' }} />;
  }

  const failures = await Promise.all(project.services
    .filter((service) => service.latest?.status === 'failed' && (!service.current || hasFailedUpdate(service)))
    .map(async (service) => ({ service, output: await lastOutput(project.id, service.latest!.id) })));
  const inProgress = project.services.filter(isInProgress);
  const history = await hostingApi<ResourceSample[]>('GET', `/projects/${project.id}/resource-history?hours=24`).catch(() => null);

  return (
    <KeepLast quiet>
      <div className="space-y-7">
        {getProjectStatus(project).key === 'silent' ? (
          <Notice
            level="error" title="The page of this application does not open"
            actions={(
              <>
                <ActionButton action={controlProject.bind(null, project.id, 'restart', undefined)} size="sm" success={`${project.name} was restarted`}>Restart</ActionButton>
                <Button asChild size="sm" variant="outline"><Link href={`/projects/${project.id}/logs`}>Open logs</Link></Button>
              </>
            )}
          >It is running, but did not answer three times in a row. If a restart does not help, its logs often show the reason.</Notice>
        ) : null}
        {inProgress.map((service) => (
          <section key={service.name} className="grid gap-6 rounded-lg border bg-card px-5 py-4 sm:grid-cols-[auto_minmax(0,1fr)]">
            <div className="space-y-3">
              <h2 className="font-semibold">{service.current ? 'Updating' : 'Deploying'}{project.services.length > 1 ? ` ${service.name}` : ''}</h2>
              <DeploymentProgress deployment={service.latest!} />
            </div>
            <div className="self-end text-sm text-muted-foreground sm:text-right">
              {service.current?.status === 'running' ? <p>The current version keeps running until the new one is ready.</p> : null}
              <Link href={`/deployments/${service.latest!.id}`} className="text-primary hover:underline">Show build output</Link>
            </div>
          </section>
        ))}

        {failures.map(({ service, output }) => (
          <FailurePanel key={service.name} project={project} deployment={service.latest!} output={output} previousVersionRuns={service.current?.status === 'running'} />
        ))}

        <section aria-labelledby="services" className="space-y-2.5">
          <h2 id="services" className="text-sm font-semibold">{project.services.length > 1 ? 'Services' : 'Application'}</h2>
          <ul className="divide-y rounded-lg border bg-card">
            {project.services.map((service) => <ServiceRow key={service.name} projectId={project.id} service={service} single={project.services.length === 1} />)}
          </ul>
        </section>

        {history && project.services.some((service) => service.current) ? (
          <section aria-labelledby="usage" className="space-y-2.5">
            <h2 id="usage" className="text-sm font-semibold">Last 24 hours</h2>
            <ResourceHistory samples={history} />
          </section>
        ) : null}

        <div className="grid gap-7 md:grid-cols-2">
          <Addresses project={project} />
          <Source project={project} />
        </div>
      </div>
    </KeepLast>
  );
}

function ServiceRow({ projectId, service, single }: { projectId: string; service: HostedService; single: boolean }) {
  const { runtime } = service;
  const share = runtime?.memoryBytes && runtime.memoryLimitBytes ? Math.min(1, runtime.memoryBytes / runtime.memoryLimitBytes) : null;

  return (
    <li className={cn('grid items-center gap-x-6 gap-y-2 px-4 py-3', single ? 'sm:grid-cols-[minmax(0,1fr)_8.5rem_minmax(0,1.6fr)]' : 'sm:grid-cols-[minmax(0,1fr)_8.5rem_minmax(0,1.6fr)_4rem]')}>
      <div className="min-w-0">
        <p className="truncate font-medium">{single ? service.framework ?? 'Application' : service.name}</p>
        <p className="text-xs text-muted-foreground">{service.kind === 'worker' ? 'Background worker' : service.exposure === 'internal' ? 'Only reachable by this project' : 'Web'}{!single && service.framework ? `, ${service.framework}` : ''}</p>
      </div>
      <StatusIndicator status={getServiceStatus(service)} />
      <div className="tabular flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        <span className="text-muted-foreground">CPU <span className="text-foreground">{formatPercent(runtime?.cpuPercent)}</span></span>
        <span className="flex items-center gap-2 text-muted-foreground">
          Memory <span className="text-foreground">{formatBytes(runtime?.memoryBytes)}</span>
          {share !== null ? (
            <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" role="meter" aria-label="Memory used of its limit" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} title={`${Math.round(share * 100)}% of the limit of ${formatBytes(runtime?.memoryLimitBytes)}`}>
              <span className={share > 0.9 ? 'block h-full bg-warning' : 'block h-full bg-primary'} style={{ width: `${Math.max(2, share * 100)}%` }} />
            </span>
          ) : null}
        </span>
        <span className="text-muted-foreground">Deployed <span className="text-foreground">{formatAgo(service.current?.createdAt)}</span></span>
        {runtime && runtime.restartCount > 0 ? <span className="text-warning">Restarted {runtime.restartCount} {runtime.restartCount === 1 ? 'time' : 'times'}</span> : null}
      </div>
      {/* The buttons on top of the page do the same for an application with a single part. */}
      {!single && service.current ? <div className="justify-self-start sm:justify-self-end"><ServiceMenu projectId={projectId} service={service.name} running={service.current.status === 'running'} disabled={isInProgress(service)} /></div> : null}
    </li>
  );
}

function Addresses({ project }: { project: HostedProject }) {
  const { local, network, public: domains } = project.addresses;
  if (!local) {
    return null;
  }
  const rows = [
    ...(project.visibility === 'network' ? [{ label: 'On your home network, also on other devices', urls: network }] : []),
    ...(project.visibility === 'public' ? [{ label: 'On the internet', urls: domains }] : []),
    { label: 'Only on this computer', urls: [local] }
  ];

  return (
    <section aria-labelledby="addresses" className="space-y-2.5">
      <h2 id="addresses" className="text-sm font-semibold">Addresses</h2>
      <dl className="space-y-2 text-sm">
        {rows.map((row) => (
          <div key={row.label}>
            <dt className="text-xs text-muted-foreground">{row.label}</dt>
            {row.urls.length > 0
              ? row.urls.map((url) => <dd key={url} className="flex items-center gap-1"><a href={url} target="_blank" rel="noreferrer" className="truncate text-primary hover:underline">{url}</a><CopyButton value={url} /></dd>)
              : <dd className="text-muted-foreground">{project.visibility === 'network' ? 'The address of this computer is not known yet. Check that the folder helper is running.' : 'Add a domain under Access.'}</dd>}
          </div>
        ))}
      </dl>
      {project.visibility === 'local' ? <p className="text-sm text-muted-foreground">Nobody else can open it. <Link href={`/projects/${project.id}/access`} className="text-primary hover:underline">Change who has access</Link></p> : null}
    </section>
  );
}

function Source({ project }: { project: HostedProject }) {
  const Icon = project.sourceType === 'folder' ? FolderOpen : project.sourceType === 'git' ? GitBranch : Package;
  const label = { folder: 'Folder on this computer', git: 'Git repository', image: 'Docker image' }[project.sourceType];

  return (
    <section aria-labelledby="source" className="space-y-2.5">
      <h2 id="source" className="text-sm font-semibold">Source</h2>
      <div className="flex gap-2.5 text-sm">
        <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="break-words">{project.sourceLabel}</p></div>
      </div>
      {project.sourceType === 'folder' ? <p className="text-sm text-muted-foreground">Changes in this folder are published when you choose Update. If it belongs to a Git repository, Update gets new commits first. The application keeps running if the folder is moved or its drive is removed.</p> : null}
    </section>
  );
}
