import Link from '@/components/link';

import { KeepLast } from '@/components/keep-last';
import { Notice } from '@/components/notice';
import { RuntimeLogs } from '@/components/runtime-logs';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function LogsPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const { project } = await loadProject(params.id);
  if (!project) {
    return <KeepLast quiet problem={{ title: 'The logs could not be loaded' }} />;
  }

  const running = project.services.filter((service) => service.current);
  const newest = project.services.map((service) => service.latest).filter((deployment) => deployment !== null).sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];

  return (
    <KeepLast quiet>
      <div className="space-y-4">
        {newest ? <p className="text-sm text-muted-foreground">These are messages of the running application. <Link href={`/deployments/${newest.id}`} className="text-primary underline underline-offset-2">Show the output of the last deployment</Link></p> : null}
        {running.length > 0
          ? <RuntimeLogs projectId={project.id} services={running.map((service) => service.name)} />
          : <Notice title="The application is not running yet">Its messages appear here after the first successful deployment.</Notice>}
      </div>
    </KeepLast>
  );
}
