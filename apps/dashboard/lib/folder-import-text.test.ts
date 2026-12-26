import { describe, expect, it } from 'vitest';

import { describeUpdate, listVersions } from './folder-import-text';
import type { DeploymentSummary, FolderImport, HostedProject } from './hosting';

const version = (id: string, status: string) => ({ id, status }) as DeploymentSummary;
const project = (current: DeploymentSummary | null, latest: DeploymentSummary | null) => ({ services: [{ current, latest }] }) as Pick<HostedProject, 'services'>;
const copy = (status: 'ready' | 'unchanged', newCommits?: number | null, changedFiles = 0) => ({
  status, report: { ignoredFiles: 0, withheldFiles: 0, privateFiles: [], unreadableFiles: 0, newCommits, changedFiles }
}) as Pick<FolderImport, 'status' | 'report'>;

const old = version('v1', 'running');
const before = listVersions(project(old, old));

describe('describeUpdate', () => {
  it('says when everything is up to date already', () => {
    expect(describeUpdate(copy('unchanged', 0), project(old, old), before)).toEqual({
      title: 'Already up to date', failed: false,
      text: 'There is nothing new in the repository, and the running version has exactly the files and settings of this project.'
    });
    expect(describeUpdate(copy('unchanged', null), project(old, old), before).text).toMatch(/^The running version has exactly/);
    expect(describeUpdate(copy('unchanged', 1, 1), project(old, old), before).text).toMatch(/^1 new commit with 1 changed file was added to your folder\. The application itself is not affected/);
  });

  it('says what was added, and follows the new version until it runs', () => {
    const describeWith = (latest: DeploymentSummary, current = old) => describeUpdate(copy('ready', 2, 14), project(current, latest), before);
    expect(describeWith(old)).toEqual({ title: 'New changes were added', failed: false, text: '2 new commits with 14 changed files were added to your folder. The new version is being built.' });
    expect(describeWith(version('v2', 'building')).text).toMatch(/is being built\.$/);
    expect(describeWith(version('v2', 'running'), version('v2', 'running')).text).toMatch(/is running\.$/);
    expect(describeWith(version('v2', 'failed'))).toMatchObject({ failed: true, title: 'New changes were added, but do not run' });
    expect(describeWith(version('v2', 'stopped')).text).toMatch(/was cancelled/);
  });

  it('does not speak of a repository when there is none', () => {
    expect(describeUpdate(copy('ready', 0), project(old, old), before).title).toBe('Nothing new in the repository');
    expect(describeUpdate(copy('ready'), project(null, null), []).title).toBe('Your folder was copied');
    expect(describeUpdate({ status: 'ready', report: null }, project(null, null), []).text).toBe('The new version is being built.');
  });
});
