import { AutoDeployForm, Schedules } from '@/components/automation-forms';
import { KeepLast } from '@/components/keep-last';
import type { ProjectDetails } from '@/lib/hosting';
import { hostingApi } from '@/lib/hosting-api';
import { loadProject } from '@/lib/project-data';
import type { ScheduledRequest } from '@/lib/schedules';

export const dynamic = 'force-dynamic';

export default async function AutomationPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ project }, details, schedules, settings] = await Promise.all([
    loadProject(params.id),
    hostingApi<ProjectDetails>('GET', `/projects/${params.id}`).catch(() => null),
    hostingApi<ScheduledRequest[]>('GET', `/projects/${params.id}/schedules`).catch(() => null),
    hostingApi<Array<{ key: string }>>('GET', `/projects/${params.id}/environment-variables`).catch(() => null)
  ]);
  if (!project || !details || !schedules || !settings) {
    return <KeepLast quiet problem={{ title: 'The scheduled tasks could not be loaded' }} />;
  }

  return (
    <KeepLast quiet>
      <div className="max-w-2xl space-y-9">
        <section aria-labelledby="updates" className="space-y-2.5">
          <h2 id="updates" className="text-sm font-semibold">Updates</h2>
          {project.sourceType === 'git'
            ? <AutoDeployForm projectId={project.id} enabled={project.autoDeploy.enabled} checkedAt={project.autoDeploy.checkedAt} error={project.autoDeploy.error} branch={details.defaultBranch} />
            : <p className="text-sm text-muted-foreground">{project.sourceType === 'folder' ? 'A folder is published when you choose Update, so unfinished work never goes online by itself. If the folder belongs to a Git repository, Update gets new commits from there first.' : 'Choose Update to download the image again.'} Projects from a Git repository can also update by themselves.</p>}
        </section>

        {project.addresses.local ? (
          <section aria-labelledby="schedules" className="space-y-2.5">
            <h2 id="schedules" className="text-sm font-semibold">Scheduled tasks</h2>
            <p className="text-sm text-muted-foreground">Opens an address of this application at set times, for example to send reminders. This replaces cron jobs of hosting services. If the computer was off, a missed task runs once when it is on again.</p>
            <Schedules projectId={project.id} schedules={schedules} settingNames={settings.map((setting) => setting.key).sort()} />
          </section>
        ) : null}
      </div>
    </KeepLast>
  );
}
