import Link from 'next/link';

import { addRedis } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { DatabaseList } from '@/components/database-list';
import { KeepLast } from '@/components/keep-last';
import type { ProjectDetails } from '@/lib/hosting';
import { describeDatabase } from '@/lib/databases';
import { fetchDatabases, hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function StoragePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project }, databases, details] = await Promise.all([
    loadProject(params.id),
    fetchDatabases(params.id).catch(() => null),
    hostingApi<ProjectDetails>('GET', `/projects/${params.id}`).catch(() => null)
  ]);
  if (!project || !databases || !details) {
    return <KeepLast quiet problem={{ title: 'The databases and folders could not be loaded' }} />;
  }
  const hasRedis = project.services.some((service) => service.name === 'redis');
  const folders = details.services.flatMap((service) => (service.volumes ?? []).map((volume) => ({ service: service.name, ...volume })));

  return (
    <KeepLast quiet>
      <div className="space-y-9">
        <section aria-labelledby="databases" className="space-y-3">
          <div>
            <h2 id="databases" className="text-sm font-semibold">Databases</h2>
            <p className="max-w-prose text-sm text-muted-foreground">A connected application receives the address of its database as DATABASE_URL. Updates and rollbacks never change the data.</p>
          </div>
          <DatabaseList projectId={project.id} services={project.services.map((service) => service.name)} databases={databases.map((database) => ({ id: database.id, name: database.name, serviceNames: database.serviceNames, verifyTls: database.verifyTls ?? false, ...describeDatabase(database) }))} />
        </section>

        <section aria-labelledby="redis" className="space-y-3">
          <div>
            <h2 id="redis" className="text-sm font-semibold">Redis</h2>
            <p className="max-w-prose text-sm text-muted-foreground">{hasRedis ? 'This project has its own Redis server. Only its services can reach it, and its data is kept between updates.' : 'A fast store for queues, sessions and caches. Only add it when the application asks for it.'}</p>
          </div>
          {hasRedis ? null : <ActionButton action={addRedis.bind(null, project.id)} variant="outline" size="sm" success="Redis was added as REDIS_URL. The project is being updated.">Add Redis</ActionButton>}
        </section>

        <section aria-labelledby="folders" className="space-y-3">
          <div>
            <h2 id="folders" className="text-sm font-semibold">Folders to keep</h2>
            <p className="max-w-prose text-sm text-muted-foreground">Files in these folders survive updates and rollbacks. Everything else an application writes is lost when it is updated.</p>
          </div>
          {folders.length > 0 ? (
            <ul className="divide-y rounded-lg border bg-card">
              {folders.map((folder) => <li key={`${folder.service}-${folder.name}`} className="flex flex-wrap gap-x-5 px-4 py-2.5"><span className="min-w-32 font-medium">{folder.name}</span><code className="text-[0.8125rem] text-muted-foreground">{folder.mountPath}</code>{project.services.length > 1 ? <span className="text-sm text-muted-foreground">{folder.service}</span> : null}</li>)}
            </ul>
          ) : null}
          <Link href={`/projects/${project.id}/configuration`} className="inline-block text-sm text-primary hover:underline">{folders.length > 0 ? 'Change folders' : 'Add a folder'}</Link>
        </section>
      </div>
    </KeepLast>
  );
}
