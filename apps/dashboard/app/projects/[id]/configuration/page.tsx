import { ConfigurationForm } from '@/components/configuration-form';
import { DeleteProject } from '@/components/delete-project';
import { KeepLast } from '@/components/keep-last';
import { fetchDatabases, hostingApi } from '@/lib/hosting-api';
import type { ProjectDetails } from '@/lib/hosting';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function ConfigurationPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project, overview }, details, databases] = await Promise.all([
    loadProject(params.id),
    hostingApi<ProjectDetails>('GET', `/projects/${params.id}`).catch(() => null),
    fetchDatabases(params.id).catch(() => null)
  ]);
  if (!project || !details || !databases) {
    return <KeepLast quiet problem={{ title: 'The configuration could not be loaded' }} />;
  }

  return (
    <KeepLast quiet>
      <div className="space-y-10">
        <ConfigurationForm project={{ id: details.id, name: details.name, services: details.services, sourceType: details.sourceType }} dockerMemoryBytes={overview?.system?.docker.memoryBytes ?? null} />
        <DeleteProject projectId={project.id} projectName={project.name} databaseCount={databases.length} hasStorage={details.services.some((service) => (service.volumes?.length ?? 0) > 0)} />
      </div>
    </KeepLast>
  );
}
