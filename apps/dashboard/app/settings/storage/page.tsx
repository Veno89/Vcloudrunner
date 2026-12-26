import type { Metadata } from 'next';
import Link from '@/components/link';
import type { StorageUsage } from '@vcloudrunner/shared-types';

import { CleanUpButton, RemoveFilesButton } from '@/components/clean-up-button';
import { CopyButton } from '@/components/copy-button';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { formatAgo, formatBytes } from '@/lib/format';
import { hostingApi } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Disk space' };

export default async function StoragePage() {
  const { overview } = await loadOverview('/settings/storage');
  const { usage, error } = await hostingApi<StorageUsage>('GET', '/platform/storage', undefined, 60_000)
    .then((data) => ({ usage: data, error: null }), (reason: unknown) => ({ usage: null, error: reason instanceof Error ? reason.message : 'Docker does not answer.' }));
  const disk = overview?.host ? { free: overview.host.diskFreeBytes, total: overview.host.diskTotalBytes } : overview?.system?.disk ? { free: overview.system.disk.freeBytes, total: overview.system.disk.totalBytes } : null;

  if (!usage) {
    return <PageLayout className="max-w-3xl"><PageHeader title="Disk space" /><Notice level="error" title="The disk space could not be measured">{error}</Notice></PageLayout>;
  }

  const kept = usage.files.filter((file) => file.projectExists);
  const abandoned = usage.files.filter((file) => !file.projectExists);
  const rows: Array<[label: string, detail: string, bytes: number]> = [
    ['Application versions', `${usage.versions.count} stored. The newest three of each application are kept, so you can roll back.`, usage.versions.bytes],
    ['Files of applications', 'Uploads and other data in folders that are kept between updates.', kept.reduce((sum, file) => sum + file.bytes, 0)],
    ['Databases', 'All PostgreSQL databases of your projects.', usage.databaseBytes],
    ['Backups', 'Stored on this computer. Copies in your backup folder are not included.', usage.backupBytes],
    ['Copies of project folders', 'Used to build again when the folder is not available.', usage.sourceCopyBytes],
    ['Vcloudrunner itself', '', usage.platformBytes]
  ];

  return (
    <PageLayout className="max-w-3xl space-y-9">
      <PageHeader title="Disk space" description={disk ? `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}` : undefined} />

      <section aria-label="What uses the disk">
        <dl className="divide-y rounded-lg border bg-card">
          {rows.map(([label, detail, bytes]) => (
            <div key={label} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 px-4 py-3">
              <dt><span className="font-medium">{label}</span>{detail ? <span className="block text-sm text-muted-foreground">{detail}</span> : null}</dt>
              <dd className="tabular font-medium">{bytes > 0 ? formatBytes(bytes) : '0'}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="leftovers" className="space-y-2.5">
        <h2 id="leftovers" className="text-base font-semibold">Leftovers</h2>
        <p className="text-sm text-muted-foreground">
          {usage.leftovers.count > 0 ? `${usage.leftovers.count} versions belong to nothing any more and use ${formatBytes(usage.leftovers.bytes)}.` : 'Nothing is left over.'} This is checked once a day. Files and databases are never removed by it.
        </p>
        <CleanUpButton />
      </section>

      {abandoned.length > 0 ? (
        <section aria-labelledby="abandoned" className="space-y-2.5">
          <h2 id="abandoned" className="text-base font-semibold">Files of deleted projects</h2>
          <p className="text-sm text-muted-foreground">You chose to keep these when you deleted the project.</p>
          <ul className="divide-y rounded-lg border bg-card">
            {abandoned.map((file) => (
              <li key={file.volume} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <span><span className="block font-medium">{file.projectName ?? 'Unknown project'}</span><span className="block text-sm text-muted-foreground">{formatBytes(file.bytes)}, created {formatAgo(file.createdAt)}</span></span>
                <RemoveFilesButton volume={file.volume} description={`the files of ${file.projectName ?? 'this project'}`} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="cache" className="space-y-1.5">
        <h2 id="cache" className="text-base font-semibold">Build cache of Docker: {formatBytes(usage.buildCacheBytes)}</h2>
        <p className="text-sm text-muted-foreground">
          Makes the next deployments faster. Docker shares it between everything on this computer, so Vcloudrunner does not delete it. To empty it, open PowerShell and run the command below. It asks before it deletes anything. Everything keeps working, only the next builds take longer.
        </p>
        <p className="flex items-center gap-1"><code className="rounded bg-muted px-2 py-1 text-sm">docker builder prune</code><CopyButton value="docker builder prune" /></p>
      </section>
      <p className="text-sm"><Link href="/settings" className="text-primary hover:underline">Back to settings</Link></p>
    </PageLayout>
  );
}
