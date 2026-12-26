import Link from '@/components/link';

import { ProjectActions } from '@/components/project-actions';
import { StatusIndicator } from '@/components/status-indicator';
import { describeAppType, getProjectStatus, hasFailedUpdate, primaryAddress } from '@/lib/app-state';
import { formatAgo, formatBytes, formatPercent } from '@/lib/format';
import type { HostedProject } from '@/lib/hosting';

const VISIBILITY = { local: 'This computer', network: 'Home network', public: 'Internet' } as const;

export function ProjectList({ projects }: { projects: HostedProject[] }) {
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {projects.map((project) => <ProjectRow key={project.id} project={project} />)}
    </ul>
  );
}

function ProjectRow({ project }: { project: HostedProject }) {
  const status = getProjectStatus(project);
  const address = primaryAddress(project);
  const runtimes = project.services.map((service) => service.runtime).filter((runtime) => runtime !== null);
  const cpu = runtimes.some((runtime) => runtime.cpuPercent !== null) ? runtimes.reduce((sum, runtime) => sum + (runtime.cpuPercent ?? 0), 0) : null;
  const memory = runtimes.some((runtime) => runtime.memoryBytes !== null) ? runtimes.reduce((sum, runtime) => sum + (runtime.memoryBytes ?? 0), 0) : null;
  const deployedAt = project.services.map((service) => service.current?.createdAt).filter((date): date is string => Boolean(date)).sort().at(-1);

  return (
    <li className="grid items-center gap-x-5 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_9rem_16.5rem_8.5rem]">
      <div className="min-w-0">
        <Link href={`/projects/${project.id}`} className="block truncate rounded-sm font-semibold hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{project.name}</Link>
        <p className="truncate text-xs text-muted-foreground">{describeAppType(project)}{address ? <>, <span className="text-foreground/80">{address.replace(/^https?:\/\//, '')}</span></> : null}</p>
      </div>
      <div>
        <StatusIndicator status={status} />
        {project.services.some(hasFailedUpdate) ? <p className="text-xs text-warning">Last update failed</p> : null}
      </div>
      <dl className="tabular grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 whitespace-nowrap text-xs text-muted-foreground">
        <div className="flex gap-1"><dt>Memory</dt><dd className="text-foreground">{formatBytes(memory)}</dd></div>
        <div className="flex gap-1"><dt>CPU</dt><dd className="text-foreground">{formatPercent(cpu)}</dd></div>
        <div className="flex gap-1"><dt className="sr-only">Visible to</dt><dd>{VISIBILITY[project.visibility]}</dd></div>
        <div className="flex gap-1"><dt>Updated</dt><dd className="text-foreground">{formatAgo(deployedAt)}</dd></div>
      </dl>
      <div className="justify-self-start md:justify-self-end"><ProjectActions project={project} compact /></div>
    </li>
  );
}
