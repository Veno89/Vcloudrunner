'use client';

import { useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { saveNotifications, testNotifications } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { CopyButton } from '@/components/copy-button';
import { QrCode } from '@/components/qr-code';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import type { NotificationChange, NotificationEvent, NotificationSettings } from '@/lib/notifications';

const EVENTS: Array<[NotificationEvent, string]> = [
  ['deployments', 'An update of an application failed'],
  ['applications', 'An application keeps stopping, or does not answer'],
  ['backups', 'A backup failed or was not copied'],
  ['automation', 'A scheduled task failed, or new commits cannot be loaded'],
  ['disk', 'The disk is nearly full'],
  ['updates', 'Security fixes were not installed for a month']
];
const CHECKBOX = 'mt-1 h-4 w-4 accent-[hsl(var(--primary))]';

export function NotificationsForm({ settings }: { settings: NotificationSettings }) {
  const [webhook, setWebhook] = useState(settings.webhook ?? '');
  const [server, setServer] = useState(settings.phone.server);
  const [problems, setProblems] = useState<string[]>([]);
  const [pending, startTransition] = useTransition();
  const save = (change: NotificationChange) => startTransition(async () => {
    const result = await saveNotifications(change);
    if (!result.ok) toast.error(result.message);
  });
  const { phone } = settings;
  const channel = `${phone.server}/${phone.topic}`;

  return (
    <div className="space-y-5">
      <label className="flex items-start gap-3">
        <input type="checkbox" className={CHECKBOX} checked={settings.enabled} disabled={pending} onChange={(event) => save({ enabled: event.target.checked })} />
        <span><span className="block font-medium">Show problems on this computer</span><span className="block text-sm text-muted-foreground">As Windows notifications, while the folder helper is running.</span></span>
      </label>
      <div className="space-y-3">
        <label className="flex items-start gap-3">
          <input type="checkbox" className={CHECKBOX} checked={phone.enabled} disabled={pending} onChange={(event) => save({ phone: { enabled: event.target.checked } })} />
          <span><span className="flex items-center gap-2 font-medium">Also send them to my phone{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}</span><span className="block text-sm text-muted-foreground">Through the free app ntfy, without an account. The messages contain names of your applications and pass through the server ntfy.sh.</span></span>
        </label>
        {phone.enabled ? (
          <div className="ml-7 flex flex-wrap gap-5 rounded-lg border bg-card px-4 py-4">
            <QrCode value={channel} label="Address of your channel" />
            <ol className="min-w-60 flex-1 list-decimal space-y-1.5 pl-4 text-sm">
              <li>Install the app <strong>ntfy</strong> on your phone, from Google Play or the App Store.</li>
              <li>In the app, choose + and enter this name: <span className="inline-flex max-w-full items-center gap-1"><code className="break-all rounded bg-muted px-1 py-0.5 text-xs">{phone.topic}</code><CopyButton value={phone.topic} label="Copy name" /></span><span className="block text-muted-foreground">The code on the left opens the same channel in the browser of the phone.</span></li>
              <li>Send a test below.</li>
            </ol>
            <p className="basis-full text-xs text-muted-foreground">Everyone who knows this name can read the messages, so keep it to yourself. <button type="button" className="rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" disabled={pending} onClick={() => save({ phone: { enabled: true, newTopic: true } })}>Create another name</button></p>
          </div>
        ) : null}
      </div>
      <div className="space-y-2">
        <ActionButton
          size="sm" variant="outline"
          action={async () => {
            const result = await testNotifications();
            setProblems(result.ok ? result.data.problems : []);
            if (result.ok && result.data.problems.length === 0) toast.success('The test was sent');
            return result;
          }}
        >Send a test</ActionButton>
        {problems.length > 0 ? <ul role="alert" className="text-sm text-danger">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul> : null}
      </div>
      <details>
        <summary className="w-fit rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Advanced</summary>
        <div className="mt-4 space-y-5">
          <fieldset className="space-y-1.5">
            <legend className="field-label">What to report</legend>
            {EVENTS.map(([event, label]) => (
              <label key={event} className="flex items-center gap-2.5 text-sm">
                <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={settings.events.includes(event)} disabled={pending} onChange={(change) => save({ events: change.target.checked ? [...settings.events, event] : settings.events.filter((item) => item !== event) })} />{label}
              </label>
            ))}
          </fieldset>
          <form className="flex flex-wrap items-end gap-2.5" onSubmit={(event) => { event.preventDefault(); save({ webhook: webhook.trim() || null }); }}>
            <div className="min-w-64 flex-1"><TextField label="Webhook" mono value={webhook} onChange={setWebhook} placeholder="https://discord.com/api/webhooks/..." hint="The address of a Discord channel, or of any program that accepts JSON. Leave it empty to send nothing." /></div>
            <Button type="submit" variant="outline" className="mb-6" disabled={pending || webhook.trim() === (settings.webhook ?? '')}>Save</Button>
          </form>
          <form className="flex flex-wrap items-end gap-2.5" onSubmit={(event) => { event.preventDefault(); save({ phone: { enabled: phone.enabled, server: server.trim() } }); }}>
            <div className="min-w-64 flex-1"><TextField label="Server of ntfy" mono required value={server} onChange={setServer} hint="Only if you run your own." /></div>
            <Button type="submit" variant="outline" className="mb-6" disabled={pending || server.trim() === phone.server}>Save</Button>
          </form>
        </div>
      </details>
    </div>
  );
}
