'use client';

import { useTransition } from 'react';
import { Loader2, Play, RotateCw, ScrollText, Square } from 'lucide-react';
import { toast } from 'sonner';

import { controlProject } from '@/app/hosting-actions';
import Link from '@/components/link';
import { ActionMenu, menuItemClass } from '@/components/menu';

/** One part of an application on its own, for example only the server. */
export function ServiceMenu({ projectId, service, running, disabled }: { projectId: string; service: string; running: boolean; disabled: boolean }) {
  const [pending, startTransition] = useTransition();
  const perform = (action: 'start' | 'stop' | 'restart', done: string) => startTransition(async () => {
    const result = await controlProject(projectId, action, service);
    if (result.ok) toast.success(`${service} ${done}`); else toast.error(result.message);
  });

  return (
    <span className="flex items-center gap-1">
      {pending ? <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Working" /> : null}
      <ActionMenu label={`Actions for ${service}`}>
        {running ? (
          <>
            <button type="button" role="menuitem" className={menuItemClass()} disabled={pending || disabled} onClick={() => perform('restart', 'was restarted')}><RotateCw className="h-4 w-4" />Restart</button>
            <button type="button" role="menuitem" className={menuItemClass()} disabled={pending || disabled} onClick={() => perform('stop', 'was stopped')}><Square className="h-4 w-4" />Stop</button>
          </>
        ) : <button type="button" role="menuitem" className={menuItemClass()} disabled={pending || disabled} onClick={() => perform('start', 'is running')}><Play className="h-4 w-4" />Start</button>}
        <Link role="menuitem" href={`/projects/${projectId}/logs`} className={menuItemClass()}><ScrollText className="h-4 w-4" />View logs</Link>
      </ActionMenu>
    </span>
  );
}
