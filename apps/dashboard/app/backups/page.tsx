import type { Metadata } from 'next';
import Link from '@/components/link';
import { ChevronRight, CircleAlert, CircleCheck, Loader2, LockKeyhole } from 'lucide-react';

import { AutoRefresh } from '@/components/auto-refresh';
import { AutomaticBackups, BackUpNow, BackupFolder, ImportBackup, RecoveryPassword } from '@/components/backup-forms';
import { KeepLast } from '@/components/keep-last';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { describeContents, isActive, type Backup, type BackupRestore, type BackupsState } from '@/lib/backups';
import { formatAgo, formatBytes } from '@/lib/format';
import { hostingApi } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Backups' };

const RECENT_MS = 60 * 60_000;

export default async function BackupsPage() {
  const { overview } = await loadOverview('/backups');
  const { state, error } = await hostingApi<BackupsState>('GET', '/backups').then((data) => ({ state: data, error: null }), (reason: unknown) => ({ state: null, error: reason instanceof Error ? reason.message : 'The backups could not be loaded.' }));
  if (!state) {
    return <PageLayout className="max-w-3xl space-y-9"><KeepLast problem={{ title: 'The backups could not be loaded', detail: error }} /><AutoRefresh seconds={5} /></PageLayout>;
  }

  const { settings, backups } = state;
  const projects = (overview?.projects ?? []).map(({ id, name }) => ({ id, name }));
  const connected = overview?.folderHelperConnected ?? false;
  const newest = backups.find((backup) => backup.status === 'ready' && backup.origin === 'local');
  const restores = state.restores.filter((restore) => restore.status === 'running' || (Date.now() - Date.parse(restore.createdAt) < RECENT_MS && (restore.status === 'failed' || restore.projectId !== null)));
  const active = state.choosingFolder || backups.some(isActive) || restores.some((restore) => restore.status === 'running');

  return (
    <PageLayout className="max-w-3xl space-y-9">
      <KeepLast>
        <div className="space-y-9">
          <PageHeader
            title="Backups"
            description={newest ? `Newest backup: ${formatAgo(newest.madeAt)}` : 'There is no backup yet. If the disk of this computer breaks, everything your applications stored is lost.'}
          />

          <BackUpNow projects={projects} busy={backups.some((backup) => backup.status === 'running')} />

          {restores.length > 0 ? (
            <section aria-label="Restoring" className="space-y-2">{restores.map((restore) => <RestoreState key={restore.id} restore={restore} />)}</section>
          ) : null}

          <section aria-labelledby="list" className="space-y-2.5">
            <h2 id="list" className="text-base font-semibold">Your backups</h2>
            {backups.length > 0 ? (
              <ul className="divide-y rounded-lg border bg-card">{backups.map((backup) => <BackupRow key={backup.id} backup={backup} />)}</ul>
            ) : <p className="text-sm text-muted-foreground">A backup contains databases, stored files, settings and a copy of the project folders, in one encrypted file.</p>}
          </section>

          <section aria-labelledby="automatic" className="space-y-2.5">
            <h2 id="automatic" className="text-base font-semibold">Automatic backups</h2>
            <AutomaticBackups key={JSON.stringify(settings)} settings={settings} projects={projects} />
          </section>

          <section aria-labelledby="folder" className="space-y-2.5">
            <h2 id="folder" className="text-base font-semibold">Backup folder</h2>
            <p className="text-sm text-muted-foreground">Every new backup is also copied here. Choose a folder on an external drive, or one that is synchronised by a cloud service. Backups that only exist on this computer do not help when its disk breaks.</p>
            {state.folderProblem ? <Notice level="error" title="The folder could not be used">{state.folderProblem}</Notice> : null}
            <BackupFolder path={settings.folderPath} choosing={state.choosingFolder} connected={connected} />
            {!connected ? <p className="text-sm text-warning">The folder helper is not running. Start Vcloudrunner from its shortcut on this computer.</p> : null}
          </section>

          <section aria-labelledby="recovery" className="space-y-2.5">
            <h2 id="recovery" className="text-base font-semibold">Recovery password</h2>
            <p className="text-sm text-muted-foreground">{settings.hasRecoveryPassword ? 'Your backups can be opened on another computer with your recovery password.' : 'Without one, backups can only be restored on this computer, as long as its settings exist. Set one now, so you can also use them on a new computer.'}</p>
            <RecoveryPassword exists={settings.hasRecoveryPassword} />
          </section>

          <section aria-labelledby="import" className="space-y-2.5">
            <h2 id="import" className="text-base font-semibold">Backup from another computer</h2>
            <p className="text-sm text-muted-foreground">Open a backup file to restore its projects here, for example after moving to a new computer.</p>
            <ImportBackup connected={connected} />
          </section>

        </div>
      </KeepLast>
      <AutoRefresh seconds={active ? 2 : 30} />
    </PageLayout>
  );
}

function RestoreState({ restore }: { restore: BackupRestore }) {
  if (restore.status === 'running') {
    return <div role="status" className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3"><Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" /><p><span className="font-medium">{restore.projectName}</span> <span className="text-muted-foreground">{restore.step ?? 'is being restored'}</span></p></div>;
  }
  return restore.status === 'done'
    ? <Notice title={`${restore.projectName} was restored`}>{restore.projectId ? <Link href={`/projects/${restore.projectId}`} className="text-primary underline underline-offset-2">Open the project</Link> : null} It is being started. Everything that existed before was left as it is.</Notice>
    : <Notice level="error" title={`${restore.projectName} could not be restored`}>{restore.errorMessage} Nothing else was changed.</Notice>;
}

function BackupRow({ backup }: { backup: Backup }) {
  const problem = backup.status === 'failed' || backup.copyStatus === 'failed' || (backup.status === 'ready' && !backup.checked && backup.errorMessage !== null);
  const Icon = isActive(backup) ? Loader2 : backup.status === 'locked' ? LockKeyhole : problem ? CircleAlert : CircleCheck;
  const detail = backup.step ?? (backup.status === 'locked' ? 'Enter the recovery password to open it'
    : backup.status === 'failed' ? backup.errorMessage
      : backup.copyStatus === 'failed' ? `Not in the backup folder. ${backup.copyError ?? ''}`
        : describeContents(backup.contents));

  return (
    <li>
      <Link href={`/backups/${backup.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <Icon className={`h-4 w-4 shrink-0 ${isActive(backup) ? 'animate-spin text-primary' : problem ? 'text-danger' : backup.status === 'locked' ? 'text-warning' : 'text-success'}`} aria-label={isActive(backup) ? 'In progress' : problem ? 'Problem' : backup.status === 'locked' ? 'Locked' : 'Good'} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{backup.origin === 'imported' ? 'From a file' : backup.trigger === 'scheduled' ? 'Automatic' : 'Made by you'}{backup.status === 'ready' ? `, ${formatAgo(backup.madeAt)}` : ''}</span>
          <span className="line-clamp-2 block text-sm text-muted-foreground">{detail}</span>
        </span>
        {backup.sizeBytes > 0 ? <span className="tabular text-sm text-muted-foreground">{formatBytes(backup.sizeBytes)}</span> : null}
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </li>
  );
}
