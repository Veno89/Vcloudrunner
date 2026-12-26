import Link from '@/components/link';

import { KeepLast } from '@/components/keep-last';
import { LocalTime } from '@/components/local-time';
import { Notice } from '@/components/notice';
import { RollBackButton } from '@/components/roll-back-button';
import { Badge } from '@/components/ui/badge';
import { formatAgo, formatDuration } from '@/lib/format';
import { fetchDeployments } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

const LABELS = {
  queued: ['Waiting', 'info'],
  building: ['In progress', 'info'],
  running: ['Current', 'success'],
  stopped: ['Stopped', 'secondary'],
  superseded: ['Earlier version', 'outline'],
  failed: ['Failed', 'destructive']
} as const;

export default async function VersionsPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project }, deployments] = await Promise.all([
    loadProject(params.id),
    fetchDeployments(params.id).catch(() => null)
  ]);
  if (!project || !deployments) {
    return <KeepLast quiet problem={{ title: 'The versions could not be loaded' }} />;
  }
  if (deployments.length === 0) {
    return <KeepLast quiet><Notice title="There are no versions yet">Every deployment is kept here, so you can return to an earlier one.</Notice></KeepLast>;
  }

  const several = project.services.length > 1;

  return (
    <KeepLast quiet>
      <div className="space-y-4">
        <p className="max-w-prose text-sm text-muted-foreground">Going back starts the stored version within seconds, without building it again. It restores the application only: databases and stored files stay as they are now.</p>
        <ul className="divide-y rounded-lg border bg-card">
          {deployments.slice(0, 50).map((deployment) => {
            const [label, variant] = LABELS[deployment.status];
            const metadata = deployment.metadata ?? {};
            const restored = typeof metadata.rolledBackFrom === 'string';
            const duration = formatDuration(deployment.startedAt ?? null, deployment.status === 'failed' ? deployment.finishedAt ?? null : null);
            return (
              <li key={deployment.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
                <Badge variant={variant} className="w-28 justify-center">{label}</Badge>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{formatAgo(deployment.createdAt)}{several ? `, ${deployment.serviceName}` : ''} <LocalTime value={deployment.createdAt} className="ml-1.5 text-xs font-normal text-muted-foreground" /></p>
                  <p className="truncate text-xs text-muted-foreground">
                    {restored ? 'Restored from an earlier version' : deployment.commitSha ? `Commit ${deployment.commitSha.slice(0, 8)}` : project.sourceType === 'folder' ? 'From the project folder' : project.sourceType === 'image' ? 'From the Docker image' : 'Newest code of the branch'}
                    {deployment.status === 'failed' && deployment.errorMessage ? `. ${deployment.errorMessage.split('\n')[0]}` : ''}{duration ? ` (after ${duration})` : ''}
                  </p>
                </div>
                <Link href={`/deployments/${deployment.id}`} className="rounded-sm text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Details</Link>
                {deployment.status === 'superseded' ? <RollBackButton projectId={project.id} deploymentId={deployment.id} available={Boolean(deployment.imageTag)} /> : null}
              </li>
            );
          })}
        </ul>
      </div>
    </KeepLast>
  );
}
