'use client';

import { useTransition } from 'react';
import { toast } from 'sonner';

import { setLocalHttps } from '@/app/hosting-actions';

export function LocalHttpsForm({ projectId, enabled }: { projectId: string; enabled: boolean }) {
  const [pending, startTransition] = useTransition();

  return (
    <section aria-labelledby="https" className="space-y-1.5">
      <h2 id="https" className="text-sm font-semibold">HTTPS on this computer</h2>
      <label className="flex items-start gap-3">
        <input
          type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={enabled} disabled={pending}
          onChange={(event) => {
            const next = event.target.checked;
            startTransition(async () => {
              const result = await setLocalHttps(projectId, next);
              if (!result.ok) {
                toast.error(result.message);
              } else {
                toast.success(`The address is ${result.data.address}${result.data.changedSettings > 0 ? '. Settings with the old address were changed, so update the application.' : ''}`);
              }
            });
          }}
        />
        <span className="text-sm text-muted-foreground">Some applications refuse to work without HTTPS. Browsers show a warning until you choose &quot;Trust secure addresses&quot; once in the Vcloudrunner menu on this computer.</span>
      </label>
    </section>
  );
}
