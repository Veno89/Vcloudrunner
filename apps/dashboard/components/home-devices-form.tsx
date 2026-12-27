'use client';

import { useTransition } from 'react';
import { toast } from 'sonner';

import { setReachesHome } from '@/app/hosting-actions';
import { Notice } from '@/components/notice';

/** `wall` is false when applications are not kept out of the home network at the moment. */
export function HomeDevicesForm({ projectId, allowed, wall }: { projectId: string; allowed: boolean; wall: boolean | null }) {
  const [pending, startTransition] = useTransition();

  return (
    <section aria-labelledby="home-devices" className="space-y-1.5">
      <h2 id="home-devices" className="text-sm font-semibold">Devices in your home</h2>
      <label className="flex items-start gap-3">
        <input
          type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={allowed} disabled={pending}
          onChange={(event) => {
            const next = event.target.checked;
            startTransition(async () => {
              const result = await setReachesHome(projectId, next);
              if (result.ok) toast.success(next ? 'The application may use devices in your home' : 'The application is kept away from devices in your home');
              else toast.error(result.message);
            });
          }}
        />
        <span><span className="block font-medium">This application may use other devices in my home</span><span className="block text-sm text-muted-foreground">Only needed if it works with a printer, a network drive or a program on this computer, for example. Without it, somebody who breaks into the application cannot get any further into your home network. The internet works either way.</span></span>
      </label>
      {wall === false && !allowed ? <Notice level="warning" title="This protection does not work right now">The application can reach devices in your home at the moment. Choose Restart in the Vcloudrunner menu. If this message stays, save the information for support there.</Notice> : null}
    </section>
  );
}
