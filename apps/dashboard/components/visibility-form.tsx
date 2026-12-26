'use client';

import { useState, useTransition } from 'react';
import { Globe2, House, Laptop, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import type { AccessState, ProjectVisibility } from '@vcloudrunner/shared-types';

import { setProjectVisibility } from '@/app/hosting-actions';
import { CopyButton } from '@/components/copy-button';
import { Notice } from '@/components/notice';
import { QrCode } from '@/components/qr-code';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const LEVELS: Array<{ id: ProjectVisibility; label: string; description: string; icon: typeof Laptop }> = [
  { id: 'local', label: 'This computer only', description: 'Nobody else can open the application.', icon: Laptop },
  { id: 'network', label: 'Home network', description: 'Phones and computers connected to the same router can open it. Without a password, unless you set one below or the application has its own sign-in.', icon: House },
  { id: 'public', label: 'Internet', description: 'Everyone can open it through your own domain and a Cloudflare tunnel.', icon: Globe2 }
];

interface VisibilityFormProps {
  projectId: string;
  projectName: string;
  visibility: ProjectVisibility;
  networkAddresses: string[];
  hostKnown: boolean;
  access: AccessState | null;
  hasPassword: boolean;
}

export function VisibilityForm({ projectId, projectName, visibility, networkAddresses, hostKnown, access, hasPassword }: VisibilityFormProps) {
  const [selected, setSelected] = useState(visibility);
  const [pending, startTransition] = useTransition();

  const save = () => startTransition(async () => {
    const result = await setProjectVisibility(projectId, selected);
    if (result.ok) {
      toast.success(selected === 'local' ? `${projectName} is only visible on this computer` : `Access to ${projectName} was changed`);
    } else {
      toast.error(result.message);
    }
  });

  return (
    <section aria-labelledby="visibility" className="space-y-4">
      <h2 id="visibility" className="text-sm font-semibold">Who can open this application?</h2>
      <div role="radiogroup" aria-labelledby="visibility" className="divide-y rounded-lg border bg-card">
        {LEVELS.map(({ id, label, description, icon: Icon }) => (
          <label key={id} className="flex cursor-pointer items-start gap-3 px-4 py-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-ring">
            <input type="radio" name="visibility" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={selected === id} onChange={() => setSelected(id)} />
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', selected === id ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
            <span><span className="block font-medium">{label}</span><span className="block text-sm text-muted-foreground">{description}</span></span>
          </label>
        ))}
      </div>

      {selected === 'network' ? (
        <Notice level={access && !access.homeNetwork ? 'warning' : 'info'} title={access?.homeNetwork ? 'Home-network access is turned on' : 'Home-network access is still turned off'}>
          {access?.homeNetwork ? <p>If a device cannot connect, set your Wi-Fi to &quot;Private network&quot; in Windows Settings, and allow Docker Desktop when Windows Security asks.</p> : (
            <ol className="list-decimal space-y-1 pl-4">
              <li>Open &quot;Vcloudrunner - More actions&quot; in the Start menu of this computer and choose Home network. This is needed once.</li>
              <li>In Windows Settings, your Wi-Fi has to be set to &quot;Private network&quot;.</li>
            </ol>
          )}
          {visibility === 'network' && networkAddresses.length > 0 ? (
            <div className="mt-3 flex flex-wrap items-center gap-4">
              <QrCode value={networkAddresses[0]!} label={`Code for ${networkAddresses[0]}`} />
              <div className="text-foreground">{networkAddresses.map((address) => <p key={address} className="flex items-center gap-1">{address}<CopyButton value={address} /></p>)}<p className="text-muted-foreground">Point the camera of your phone at the code to open it.</p></div>
            </div>
          ) : null}
          {visibility === 'network' && !hostKnown ? <p className="mt-2">The address appears here once the folder helper reports the network of this computer.</p> : null}
        </Notice>
      ) : null}
      {selected === 'public' ? (
        <Notice level="warning" title="Everyone on the internet will be able to open it">
          <p>{hasPassword ? 'Visitors have to enter your password first.' : 'Everything the application shows without a sign-in becomes public. If it has no sign-in of its own, set a password below first.'} The dashboard, your databases and your other applications are never published. The steps are below.</p>
        </Notice>
      ) : null}

      <Button type="button" disabled={pending || selected === visibility} onClick={save}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
    </section>
  );
}
