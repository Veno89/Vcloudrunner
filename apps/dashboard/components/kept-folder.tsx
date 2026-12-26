'use client';

import { useState } from 'react';

import { FileBrowser } from '@/components/file-browser';

export function KeptFolder({ projectId, service, name, mountPath, showService }: { projectId: string; service: string; name: string; mountPath: string; showService: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <li className="px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="min-w-32 font-medium">{name}</span>
        <code className="text-[0.8125rem] text-muted-foreground">{mountPath}</code>
        {showService ? <span className="text-sm text-muted-foreground">{service}</span> : null}
        <button type="button" aria-expanded={open} className="ml-auto rounded-sm text-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen((value) => !value)}>{open ? 'Hide files' : 'Show files'}</button>
      </div>
      {open ? <div className="mt-3 border-t pt-3"><FileBrowser projectId={projectId} service={service} volume={name} /></div> : null}
    </li>
  );
}
