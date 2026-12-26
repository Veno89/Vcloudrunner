import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from '@/components/link';
import { ChevronLeft } from 'lucide-react';

import { AutoRefresh } from '@/components/auto-refresh';
import { CopyButton } from '@/components/copy-button';
import { KeepLast } from '@/components/keep-last';
import { ProjectActions } from '@/components/project-actions';
import { StatusIndicator } from '@/components/status-indicator';
import { WaitingChanges } from '@/components/waiting-changes';
import { describeAppType, getProjectStatus, isInProgress, primaryAddress } from '@/lib/app-state';
import type { HostedProject } from '@/lib/hosting';
import { loadProject } from '@/lib/project-data';
import { ProjectTabs } from './project-tabs';

interface ProjectLayoutProps {
  children: ReactNode;
  params: Promise<{ id: string }>;
}

export async function generateMetadata(props: ProjectLayoutProps): Promise<Metadata> {
  const params = await props.params;
  const { project } = await loadProject(params.id);
  return { title: project?.name ?? 'Project' };
}

export default async function ProjectLayout(props: ProjectLayoutProps) {
  const params = await props.params;

  const {
    children
  } = props;

  const { project, error } = await loadProject(params.id);

  return (
    <>
      <KeepLast problem={project ? null : { title: 'The project could not be loaded', detail: error }}>{project ? <ProjectFrame project={project}>{children}</ProjectFrame> : null}</KeepLast>
      <AutoRefresh seconds={!project ? 5 : project.services.some(isInProgress) ? 2 : 20} />
    </>
  );
}

function ProjectFrame({ project, children }: { project: HostedProject; children: ReactNode }) {
  const address = primaryAddress(project);

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <Link href="/" className="inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronLeft className="h-4 w-4" />Applications</Link>
        <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <h1 className="text-[1.375rem] font-semibold leading-tight tracking-tight">{project.name}</h1>
              <StatusIndicator status={getProjectStatus(project)} />
            </div>
            <p className="flex min-h-7 flex-wrap items-center gap-x-1 text-sm text-muted-foreground">
              <span>{describeAppType(project)}{address ? ',' : ''}</span>
              {address ? <><span className="text-foreground/85">{address.replace(/^https?:\/\//, '')}</span><CopyButton value={address} /></> : null}
            </p>
          </div>
          <ProjectActions project={project} />
        </header>
        {project.waitingChanges && project.waitingChanges !== 'none' && !project.services.some(isInProgress) ? <WaitingChanges projectId={project.id} needs={project.waitingChanges} /> : null}
        <ProjectTabs projectId={project.id} />
      </div>
      {children}
    </div>
  );
}
