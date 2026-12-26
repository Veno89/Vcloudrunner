import type { ReactNode } from 'react';

import { AutoDeployForm, Schedules } from '@/components/automation-forms';
import { ConfigurationForm } from '@/components/configuration-form';
import { DeleteProject } from '@/components/delete-project';
import { KeepLast } from '@/components/keep-last';
import { SettingsEditor } from '@/components/settings-editor';
import { SourceForm } from '@/components/source-form';
import type { ProjectDetails } from '@/lib/hosting';
import { fetchDatabases, hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';
import type { ScheduledRequest } from '@/lib/schedules';

export const dynamic = 'force-dynamic';

export default async function ProjectSettingsPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const [{ project, overview }, details, names, schedules, databases] = await Promise.all([
    loadProject(id),
    hostingApi<ProjectDetails>('GET', `/projects/${id}`).catch(() => null),
    // Only names leave the server. Values follow when somebody asks to see one.
    hostingApi<Array<{ key: string }>>('GET', `/projects/${id}/environment-variables`).then((rows) => rows.map((row) => row.key).sort((left, right) => left.localeCompare(right)), () => null),
    hostingApi<ScheduledRequest[]>('GET', `/projects/${id}/schedules`).catch(() => null),
    fetchDatabases(id).catch(() => null)
  ]);
  if (!project || !details || !names || !schedules || !databases) {
    return <KeepLast quiet problem={{ title: 'The settings could not be loaded' }} />;
  }

  return (
    <KeepLast quiet>
      <div className="max-w-3xl space-y-11">
        <Section id="values" title="Values and secrets" description="Passwords, keys and addresses that the application reads when it starts. Developers call them environment variables. They are stored encrypted.">
          <SettingsEditor projectId={project.id} names={names} />
        </Section>

        <Section id="resources" title="Memory and folders">
          <ConfigurationForm project={{ id: details.id, name: details.name, services: details.services, sourceType: details.sourceType }} dockerMemoryBytes={overview?.system?.docker.memoryBytes ?? null} />
        </Section>

        <Section id="source" title="Source" description={project.sourceType === 'folder' ? 'A folder is published when you choose Update, so unfinished work never goes online by itself. If it belongs to a Git repository, Update gets new commits from there first.' : 'Where the next version comes from. The running one is not touched.'}>
          {project.sourceType === 'folder' ? <p className="break-words text-sm">{project.sourceLabel}<span className="block text-muted-foreground">To use another folder, open the menu next to Update and choose Change folder and update.</span></p>
            : <SourceForm key={project.sourceLabel + details.defaultBranch} projectId={project.id} source={project.sourceType === 'image' ? { type: 'image', image: details.sourceImage ?? '' } : { type: 'git', repositoryUrl: details.gitRepositoryUrl ?? '', branch: details.defaultBranch }} />}
          {project.sourceType === 'git' ? <AutoDeployForm projectId={project.id} enabled={project.autoDeploy.enabled} checkedAt={project.autoDeploy.checkedAt} error={project.autoDeploy.error} branch={details.defaultBranch} /> : null}
        </Section>

        {project.addresses.local ? (
          <Section id="schedules" title="Scheduled tasks" description="Opens an address of this application at set times, for example to send reminders. This replaces cron jobs of hosting services. If the computer was off, a missed task runs once when it is on again.">
            <Schedules projectId={project.id} schedules={schedules} settingNames={names} />
          </Section>
        ) : null}

        <DeleteProject projectId={project.id} projectName={project.name} databaseCount={databases.length} hasStorage={details.services.some((service) => (service.volumes?.length ?? 0) > 0)} />
      </div>
    </KeepLast>
  );
}

function Section({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-16 space-y-4">
      <div>
        <h2 id={`${id}-title`} className="text-base font-semibold">{title}</h2>
        {description ? <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}
