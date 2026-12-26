import Link from '@/components/link';

import { addRedis } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { DatabaseList } from '@/components/database-list';
import { DatabasePrograms } from '@/components/database-programs';
import { KeepLast } from '@/components/keep-last';
import { KeptFolder } from '@/components/kept-folder';
import type { ProjectDetails } from '@/lib/hosting';
import { describeDatabase } from '@/lib/databases';
import { fetchDatabases, hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function StoragePage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project }, databases, details, programs] = await Promise.all([
    loadProject(params.id),
    fetchDatabases(params.id).catch(() => null),
    hostingApi<ProjectDetails>('GET', `/projects/${params.id}`).catch(() => null),
    hostingApi<{ openUntil: string | null; port: number }>('GET', '/platform/database-access').catch(() => null)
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
            <p className="max-w-prose text-sm text-muted-foreground">A connected application receives the address of its database as DATABASE_URL. Updates never change the data.</p>
          </div>
          <DatabaseList projectId={project.id} services={project.services.map((service) => service.name)} databases={databases.map((database) => ({ id: database.id, name: database.name, serviceNames: database.serviceNames, verifyTls: database.verifyTls ?? false, ...describeDatabase(database) }))} programPort={programs?.openUntil ? programs.port : null} />
          {programs && databases.length > 0 ? <DatabasePrograms openUntil={programs.openUntil} port={programs.port} /> : null}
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
              {folders.map((folder) => <KeptFolder key={`${folder.service}-${folder.name}`} projectId={project.id} service={folder.service} name={folder.name} mountPath={folder.mountPath} showService={project.services.length > 1} />)}
            </ul>
          ) : null}
          <Link href={`/projects/${project.id}/settings#resources`} className="inline-block text-sm text-primary hover:underline">{folders.length > 0 ? 'Change folders' : 'Add a folder'}</Link>
        </section>
      </div>
    </KeepLast>
  );
}
