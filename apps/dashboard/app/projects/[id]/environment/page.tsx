import { Notice } from '@/components/notice';
import { SettingsEditor } from '@/components/settings-editor';
import { hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';

export const dynamic = 'force-dynamic';

export default async function ProjectSettingsPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project }, settings] = await Promise.all([
    loadProject(params.id),
    hostingApi<Array<{ key: string; updatedAt: string }>>('GET', `/projects/${params.id}/environment-variables`)
      // Only names leave the server. Values follow when somebody asks to see one.
      .then((rows) => rows.map(({ key, updatedAt }) => ({ key, updatedAt })).sort((left, right) => left.key.localeCompare(right.key)))
      .catch(() => null)
  ]);
  if (!project) {
    return null;
  }

  return settings
    ? <SettingsEditor projectId={project.id} settings={settings} deployedAt={project.services.map((service) => service.current?.createdAt ?? null).filter((date): date is string => date !== null).sort()[0] ?? null} />
    : <Notice level="error" title="The settings could not be loaded">Reload the page in a moment.</Notice>;
}
