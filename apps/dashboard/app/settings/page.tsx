import type { Metadata } from 'next';
import Link from '@/components/link';
import { ChevronRight, HardDrive, User } from 'lucide-react';

import { NotificationsForm } from '@/components/notifications-form';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { formatBytes } from '@/lib/format';
import { loadGitHub } from '@/lib/github';
import { hostingApi } from '@/lib/hosting-api';
import type { NotificationSettings } from '@/lib/notifications';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

const LINKS = [
  { href: '/settings/account', label: 'Account', description: 'Name, email and password', icon: User },
  { href: '/settings/storage', label: 'Disk space', description: 'What uses the disk, and what can be removed', icon: HardDrive }
];

const MENU_ACTIONS: Array<[string, string]> = [
  ['Repair', 'Rebuilds Vcloudrunner and picks free ports. Keeps applications, data and settings.'],
  ['Update', 'Downloads the newest version after saving a safety copy.'],
  ['Home network and Internet access', 'Opens the doors that applications can use. Each application still has to be opened under Access.'],
  ['Start automatically', 'Brings everything back after you sign in to Windows.'],
  ['Save diagnostic information', 'Collects details for troubleshooting, without passwords.']
];

export default async function SettingsPage() {
  const [{ overview }, notifications, github] = await Promise.all([
    loadOverview('/settings'),
    hostingApi<NotificationSettings>('GET', '/platform/notifications').catch(() => null),
    loadGitHub()
  ]);

  return (
    <PageLayout className="max-w-3xl space-y-9">
      <PageHeader title="Settings" />

      <ul className="divide-y rounded-lg border bg-card">
        {LINKS.map(({ href, label, description, icon: Icon }) => (
          <li key={href}>
            <Link href={href} className="flex items-center gap-3 px-4 py-3 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1"><span className="block font-medium">{label}</span><span className="block text-sm text-muted-foreground">{description}</span></span>
              <ChevronRight className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>

      {github ? (
        <section aria-labelledby="github" className="space-y-2.5">
          <h2 id="github" className="text-base font-semibold">GitHub</h2>
          <p className="text-sm text-muted-foreground">{github.installations.length > 0 ? `Connected: ${github.installations.map((item) => item.accountLogin).join(', ')}.` : 'Connect GitHub to deploy private repositories.'}</p>
          <Button asChild variant="outline" size="sm"><a href={github.installUrl}>{github.installations.length > 0 ? 'Change access' : 'Connect GitHub'}</a></Button>
        </section>
      ) : null}

      {notifications ? (
        <section aria-labelledby="notifications" className="space-y-2.5">
          <h2 id="notifications" className="text-base font-semibold">Notifications</h2>
          <NotificationsForm key={JSON.stringify([notifications.webhook, notifications.phone.server])} settings={notifications} />
        </section>
      ) : null}

      <section aria-labelledby="computer" className="space-y-2.5">
        <h2 id="computer" className="text-base font-semibold">This computer</h2>
        <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">Folder helper</dt><dd>{overview?.folderHelperConnected ? 'Running' : 'Not running. Start Vcloudrunner from its shortcut.'}</dd>
          <dt className="text-muted-foreground">Docker</dt><dd>{overview?.system ? `${overview.system.docker.version}, up to ${formatBytes(overview.system.docker.memoryBytes)} memory and ${overview.system.docker.cpus} processors` : 'Does not answer'}</dd>
          {overview?.host ? <><dt className="text-muted-foreground">Windows</dt><dd>{overview.host.computerName}, {overview.host.operatingSystem}, {formatBytes(overview.host.memoryTotalBytes)} memory</dd></> : null}
        </dl>
      </section>

      <section aria-labelledby="menu" className="space-y-2.5">
        <h2 id="menu" className="text-base font-semibold">In the Vcloudrunner menu on this computer</h2>
        <p className="text-sm text-muted-foreground">These actions change the server itself, so they are not available in the browser. Open &quot;Vcloudrunner - More actions&quot; in the Start menu.</p>
        <dl className="space-y-2 text-sm">{MENU_ACTIONS.map(([name, text]) => <div key={name}><dt className="font-medium">{name}</dt><dd className="text-muted-foreground">{text}</dd></div>)}</dl>
      </section>

      <details>
        <summary className="w-fit rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Advanced</summary>
        <p className="mt-3 text-sm"><Link href="/settings/tokens" className="text-primary hover:underline">API tokens</Link> <span className="text-muted-foreground">give scripts and other programs access to Vcloudrunner.</span></p>
      </details>
    </PageLayout>
  );
}
