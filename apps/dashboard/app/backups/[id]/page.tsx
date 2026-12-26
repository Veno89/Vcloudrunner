import type { Metadata } from 'next';
import Link from '@/components/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';

import { checkBackup, copyBackup } from '@/app/backups/actions';
import { ActionButton } from '@/components/action-button';
import { AutoRefresh } from '@/components/auto-refresh';
import { DeleteBackup, RestoreProject, UnlockBackup } from '@/components/backup-forms';
import { KeepLast } from '@/components/keep-last';
import { LocalTime } from '@/components/local-time';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { describeCheck, describeCopy, isActive, type BackupContents, type BackupsState } from '@/lib/backups';
import { formatAgo, formatBytes } from '@/lib/format';
import { hostingApi } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Backup' };

function describeProject(project: BackupContents) {
  return ['Settings', ...(project.databases > 0 ? [project.databases === 1 ? 'database' : `${project.databases} databases`] : []), ...(project.files > 0 ? ['stored files'] : []), ...(project.source ? ['copy of the folder'] : [])].join(', ');
}

export default async function BackupPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const [{ overview }, state] = await Promise.all([loadOverview(`/backups/${params.id}`), hostingApi<BackupsState>('GET', '/backups').catch(() => null)]);
  if (!state) {
    return <PageLayout className="max-w-3xl space-y-8"><KeepLast problem={{ title: 'The backup could not be loaded' }} /><AutoRefresh seconds={5} /></PageLayout>;
  }
  const backup = state.backups.find((item) => item.id === params.id);
  if (!backup) {
    notFound();
  }
  const names = new Set((overview?.projects ?? []).map((project) => project.name));
  const copy = describeCopy(backup);

  return (
    <PageLayout className="max-w-3xl space-y-8">
      <KeepLast>
        <div className="space-y-8">
          <div className="space-y-4">
            <Link href="/backups" className="inline-flex items-center gap-1 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronLeft className="h-4 w-4" />Backups</Link>
            <PageHeader title={backup.status === 'ready' ? `Backup from ${formatAgo(backup.madeAt)}` : 'Backup'} description={backup.status === 'ready' ? <><LocalTime value={backup.madeAt} />, {formatBytes(backup.sizeBytes)}</> : undefined} />
          </div>

          {backup.step ? <Notice title="In progress">{backup.step}</Notice> : null}
          {backup.status === 'failed' ? <Notice level="error" title="This backup is not usable">{backup.errorMessage}</Notice> : null}
          {backup.status === 'ready' && !backup.checked && backup.errorMessage ? <Notice level="error" title="Do not rely on this backup">{backup.errorMessage} Make a new one.</Notice> : null}

          {backup.status === 'locked' && !backup.step ? (
            <section className="space-y-3"><h2 className="text-base font-semibold">This backup was made on another computer</h2><UnlockBackup id={backup.id} /></section>
          ) : null}

          {backup.status === 'ready' ? (
            <>
              <section aria-labelledby="projects" className="space-y-2.5">
                <h2 id="projects" className="text-base font-semibold">Projects in this backup</h2>
                <ul className="divide-y rounded-lg border bg-card">
                  {backup.contents.map((project) => (
                    <li key={project.projectId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                      <span><span className="block font-medium">{project.name}</span><span className="block text-sm text-muted-foreground">{describeProject(project)}</span></span>
                      <RestoreProject backupId={backup.id} project={{ id: project.projectId, name: project.name }} taken={names.has(project.name)} />
                    </li>
                  ))}
                </ul>
              </section>

              <section aria-labelledby="state" className="space-y-2.5">
                <h2 id="state" className="text-base font-semibold">Can it be trusted?</h2>
                <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
                  <dt className="text-muted-foreground">Checked</dt><dd>{describeCheck(backup.checked)}{backup.checkedAt && backup.checked ? `, ${formatAgo(backup.checkedAt)}` : ''}</dd>
                  {copy ? <><dt className="text-muted-foreground">Copy</dt><dd className={backup.copyStatus === 'failed' ? 'text-danger' : undefined}>{copy}</dd></> : null}
                  <dt className="text-muted-foreground">File</dt><dd className="break-all font-mono text-[0.8125rem]">{backup.fileName}</dd>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <ActionButton action={checkBackup.bind(null, backup.id)} variant="outline" size="sm" disabled={isActive(backup)}>Check again</ActionButton>
                  {copy && backup.copyStatus !== 'copying' && backup.copyStatus !== 'copied' ? <ActionButton action={copyBackup.bind(null, backup.id)} variant="outline" size="sm">Copy now</ActionButton> : null}
                </div>
              </section>
            </>
          ) : null}

          {!isActive(backup) ? <DeleteBackup id={backup.id} copied={backup.copyStatus === 'copied'} /> : null}
        </div>
      </KeepLast>
      <AutoRefresh seconds={isActive(backup) ? 2 : 30} />
    </PageLayout>
  );
}
