'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ExternalLink, FolderSync, Hammer, Loader2, Play, RefreshCw, RotateCw, ScrollText, Settings2, Square } from 'lucide-react';
import { toast } from 'sonner';

import { controlProject, deployProject, type ActionResult } from '@/app/hosting-actions';
import { ActionMenu, menuItemClass } from '@/components/menu';
import { Button } from '@/components/ui/button';
import { getProjectStatus, isInProgress } from '@/lib/app-state';
import type { HostedProject } from '@/lib/hosting';
import { describeImport, useFolderImport } from '@/lib/use-folder-import';

interface ProjectActionsProps {
  project: HostedProject;
  /** Rows show icons; the project page shows labels. */
  compact?: boolean;
}

export function ProjectActions({ project, compact = false }: ProjectActionsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const folder = useFolderImport(() => {
    toast.success(`${project.name} is being updated`);
    router.refresh();
  });

  const status = getProjectStatus(project);
  // The dashboard is only open on this computer, and here this address works without a network.
  const address = project.addresses.local;
  const hasVersion = project.services.some((service) => service.current);
  const isRunning = project.services.some((service) => service.current?.status === 'running');
  const deploying = project.services.some(isInProgress);
  const copying = folder.state.phase === 'working';
  const disabled = pending || copying;

  const perform = (label: string, done: string, work: () => Promise<ActionResult<unknown>>) => {
    setBusyLabel(label);
    startTransition(async () => {
      const result = await work();
      setBusyLabel(null);
      if (result.ok) {
        toast.success(done);
      } else {
        toast.error(result.message);
      }
    });
  };
  const redeploy = (noCache = false) => {
    if (project.sourceType === 'folder' && !noCache) {
      void folder.start({ projectId: project.id });
      return;
    }
    perform('Starting', `${project.name} is being updated`, () => deployProject(project.id, noCache));
  };

  const working = copying ? describeImport(folder.state.phase === 'working' ? folder.state.current : ({} as never)) : pending ? busyLabel : null;
  const error = folder.state.phase === 'error' ? folder.state : null;

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-1.5">
        {working ? <span role="status" className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{working}</span> : null}

        {address && status.key !== 'not-deployed' && hasVersion ? (
          <Button asChild size="sm" variant={compact ? 'outline' : 'default'} className={isRunning ? undefined : 'pointer-events-none opacity-50'}>
            <a href={address} target="_blank" rel="noreferrer" aria-disabled={!isRunning}>{compact ? 'Open' : 'Open application'}<ExternalLink className="h-3.5 w-3.5" /></a>
          </Button>
        ) : null}
        {hasVersion && !isRunning ? (
          <Button type="button" size="sm" variant="outline" disabled={disabled || deploying} onClick={() => perform('Starting', `${project.name} is running`, () => controlProject(project.id, 'start'))}>
            <Play className="h-3.5 w-3.5" />Start
          </Button>
        ) : null}
        {!compact ? (
          <Button type="button" size="sm" variant={hasVersion ? 'outline' : 'default'} disabled={disabled || deploying} onClick={() => redeploy()}>
            <RefreshCw className="h-3.5 w-3.5" />{hasVersion ? 'Update' : 'Deploy'}
          </Button>
        ) : null}

        <ActionMenu label={`More actions for ${project.name}`}>
          {compact ? <MenuButton icon={<RefreshCw className="h-4 w-4" />} disabled={disabled || deploying} onClick={() => redeploy()}>{project.sourceType === 'folder' ? 'Update from folder' : hasVersion ? 'Update' : 'Deploy'}</MenuButton> : null}
          {isRunning ? (
            <>
              <MenuButton icon={<RotateCw className="h-4 w-4" />} disabled={disabled || deploying} onClick={() => perform('Restarting', `${project.name} was restarted`, () => controlProject(project.id, 'restart'))}>Restart</MenuButton>
              <MenuButton icon={<Square className="h-4 w-4" />} disabled={disabled || deploying} onClick={() => perform('Stopping', `${project.name} was stopped`, () => controlProject(project.id, 'stop'))}>Stop</MenuButton>
            </>
          ) : null}
          <Link role="menuitem" href={`/projects/${project.id}/logs`} className={menuItemClass()}><ScrollText className="h-4 w-4" />View logs</Link>
          {!compact ? (
            <>
              <MenuButton icon={<Hammer className="h-4 w-4" />} disabled={disabled || deploying} onClick={() => redeploy(true)}>Rebuild without cache</MenuButton>
              {project.sourceType === 'folder' ? <MenuButton icon={<FolderSync className="h-4 w-4" />} disabled={disabled || deploying} onClick={() => void folder.start({ projectId: project.id, chooseFolder: true })}>Change folder and update</MenuButton> : null}
            </>
          ) : null}
          <Link role="menuitem" href={`/projects/${project.id}/configuration`} className={menuItemClass()}><Settings2 className="h-4 w-4" />Configuration</Link>
        </ActionMenu>
      </div>

      {error ? (
        <div role="alert" className="max-w-sm rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-left text-sm">
          <p>{error.message}</p>
          <div className="mt-2 flex gap-2">
            {error.code === 'FOLDER_MISSING' || error.code === 'FOLDER_UNKNOWN' || error.code === 'DRIVE_MISSING' ? <Button type="button" size="sm" variant="outline" onClick={() => void folder.start({ projectId: project.id, chooseFolder: true })}>Choose folder</Button> : null}
            <Button type="button" size="sm" variant="ghost" onClick={folder.reset}>Close</Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MenuButton({ icon, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: React.ReactNode }) {
  return <button type="button" role="menuitem" className={menuItemClass()} {...props}>{icon}{children}</button>;
}
