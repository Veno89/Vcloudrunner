'use client';

import { setDatabaseAccess } from '@/app/hosting-actions';
import { ActionButton } from '@/components/action-button';
import { LocalTime } from '@/components/local-time';

/** Lets programs such as DBeaver connect from this computer, for some hours. */
export function DatabasePrograms({ openUntil, port }: { openUntil: string | null; port: number }) {
  return (
    <details open={openUntil !== null}>
      <summary className="w-fit rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Connect a database program</summary>
      <div className="mt-3 max-w-prose space-y-3 text-sm">
        <p className="text-muted-foreground">Programs such as DBeaver or pgAdmin on this computer can open your databases while this is switched on. It ends by itself after 12 hours. Other devices can never connect.</p>
        {openUntil ? <p>Open until <LocalTime value={openUntil} />. Host <code className="rounded bg-muted px-1 py-0.5">localhost</code>, port <code className="rounded bg-muted px-1 py-0.5">{port}</code>. &quot;Show address and password&quot; in the menu of a database has the rest.</p> : null}
        <ActionButton action={setDatabaseAccess.bind(null, openUntil === null)} size="sm" variant="outline" success={openUntil ? 'Database programs cannot connect any more' : 'Database programs can connect now'}>{openUntil ? 'Close now' : 'Open for 12 hours'}</ActionButton>
      </div>
    </details>
  );
}
