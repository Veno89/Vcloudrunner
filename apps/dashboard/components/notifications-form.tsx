'use client';

import { useTransition } from 'react';
import { toast } from 'sonner';

import { setNotifications } from '@/app/hosting-actions';

export function NotificationsForm({ enabled }: { enabled: boolean }) {
  const [pending, startTransition] = useTransition();
  return (
    <label className="flex items-start gap-3">
      <input
        type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={enabled} disabled={pending}
        onChange={(event) => {
          const next = event.target.checked;
          startTransition(async () => {
            const result = await setNotifications(next);
            if (!result.ok) toast.error(result.message);
          });
        }}
      />
      <span><span className="block font-medium">Show problems as Windows notifications</span><span className="block text-sm text-muted-foreground">When an update or a backup fails, or an application keeps stopping. They appear while the folder helper is running.</span></span>
    </label>
  );
}
