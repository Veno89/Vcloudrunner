import { ConfigurationForm } from '@/components/configuration-form';
import { DeleteProject } from '@/components/delete-project';
import { Notice } from '@/components/notice';
import { fetchProjectDatabases } from '@/lib/api';
import { hostingApi } from '@/lib/hosting-api';
import type { ApiProject } from '@/lib/api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function ConfigurationPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project, overview }, details, databases] = await Promise.all([
    loadProject(params.id),
    hostingApi<ApiProject>('GET', `/projects/${params.id}`).catch(() => null),
    fetchProjectDatabases(params.id).catch(() => [])
  ]);
  if (!project) {
    return null;
  }
  if (!details) {
    return <Notice level="error" title="The configuration could not be loaded">Reload the page in a moment.</Notice>;
  }

  return (
    <div className="space-y-10">
      <ConfigurationForm project={{ id: details.id, name: details.name, services: details.services, sourceType: details.sourceType }} dockerMemoryBytes={overview?.system?.docker.memoryBytes ?? null} />
      <DeleteProject projectId={project.id} projectName={project.name} databaseCount={databases.length} hasStorage={details.services.some((service) => (service.volumes?.length ?? 0) > 0)} />
    </div>
  );
}
