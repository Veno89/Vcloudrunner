import type { FolderImport, HostedProject } from './hosting';

export function describeImport(current: FolderImport) {
  if (current.status === 'choosing') {
    return 'Choose the folder in the window that opened on this computer.';
  }
  if (current.status === 'pending') {
    return 'Opening the folder';
  }
  if (current.status === 'fetching') {
    return 'Looking for new changes in the repository';
  }
  return current.fileCount > 0 ? `Copying ${current.fileCount.toLocaleString('en')} files` : 'Copying the folder';
}

type Versions = Pick<HostedProject, 'services'>;

/** The versions that a project had when an update was started. */
export function listVersions({ services }: Versions) {
  return services.flatMap(({ current, latest }) => [current?.id, latest?.id]).filter((id) => id !== undefined);
}

function describeNewVersion({ services }: Versions, before: string[]): { version: string; failed: boolean } {
  const states = services.flatMap(({ latest }) => (latest && !before.includes(latest.id) ? [latest.status] : []));
  if (states.length === 0 || states.includes('queued') || states.includes('building')) {
    return { version: 'The new version is being built.', failed: false };
  }
  if (states.includes('failed')) {
    return { version: 'The new version could not be started. The project page says why.', failed: true };
  }
  return { version: states.every((state) => state === 'running') ? 'The new version is running.' : 'The update was cancelled.', failed: false };
}

const count = (value: number, one: string, many: string) => `${value.toLocaleString('en')} ${value === 1 ? one : many}`;

/** What an update found, and what became of it. */
export function describeUpdate({ status, report }: Pick<FolderImport, 'status' | 'report'>, project: Versions, before: string[]): { title: string; text: string; failed: boolean } {
  const commits = report?.newCommits ?? null;
  const added = commits ? `${count(commits, 'new commit', 'new commits')} with ${count(report?.changedFiles ?? 0, 'changed file', 'changed files')} ${commits === 1 ? 'was' : 'were'} added to your folder.` : '';

  if (status === 'unchanged') {
    return {
      title: 'Already up to date', failed: false,
      text: added
        ? `${added} The application itself is not affected, so nothing was built.`
        : `${commits === 0 ? 'There is nothing new in the repository, and the' : 'The'} running version has exactly the files and settings of this project.`
    };
  }
  const { version, failed } = describeNewVersion(project, before);
  if (added) {
    return { title: failed ? 'New changes were added, but do not run' : 'New changes were added', text: `${added} ${version}`, failed };
  }
  return commits === 0
    ? { title: 'Nothing new in the repository', text: `Your folder is used as it is. ${version}`, failed }
    : { title: 'Your folder was copied', text: version, failed };
}
