'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import Link from '@/components/link';
import { useRouter } from 'next/navigation';
import { ExternalLink, FolderSync, Hammer, Loader2, Play, RefreshCw, RotateCw, ScrollText, Settings2, Square } from 'lucide-react';
import { toast } from 'sonner';

import { controlProject, deployProject } from '@/app/hosting-actions';
import type { ActionResult } from '@/lib/action-result';
import { FolderProblem, UpdateResult, type FinishedUpdate } from '@/components/folder-update';
import { ActionMenu, menuItemClass } from '@/components/menu';
import { Button } from '@/components/ui/button';
import { getProjectStatus, isInProgress } from '@/lib/app-state';
import { describeImport, listVersions } from '@/lib/folder-import-text';
import type { HostedProject } from '@/lib/hosting';
import { useFolderImport } from '@/lib/use-folder-import';

interface ProjectActionsProps {
  project: HostedProject;
  /** Rows show icons; the project page shows labels. */
  compact?: boolean;
}

export function ProjectActions({ project, compact = false }: ProjectActionsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [update, setUpdate] = useState<FinishedUpdate | null>(null);
  const before = useRef<string[]>([]);
  const folder = useFolderImport((copy) => {
    setUpdate({ copy, before: before.current });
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

  // While an update is on its way, the page may already load the version it creates.
  useEffect(() => {
    if (!copying) before.current = listVersions(project);
  }, [copying, project]);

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

  const openLabel = <>{compact ? 'Open' : 'Open application'}<ExternalLink className="h-3.5 w-3.5" /></>;
  const working = copying ? describeImport(folder.state.phase === 'working' ? folder.state.current : ({} as never)) : pending ? busyLabel : null;

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-1.5">
        {working ? <span role="status" className="mr-1 inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" />{working}</span> : null}

        {address && status.key !== 'not-deployed' && hasVersion && (isRunning || !compact) ? (
          <Button asChild={isRunning} type="button" size="sm" variant={compact ? 'outline' : 'default'} disabled={!isRunning}>
            {isRunning ? <a href={address} target="_blank" rel="noreferrer">{openLabel}</a> : openLabel}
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
          <Link role="menuitem" href={`/projects/${project.id}/settings`} className={menuItemClass()}><Settings2 className="h-4 w-4" />Settings</Link>
        </ActionMenu>
      </div>

      <FolderProblem folder={folder} />
      {update && folder.state.phase === 'idle' ? <UpdateResult update={update} project={project} onForce={() => void folder.again({ evenIfUnchanged: true })} onClose={() => setUpdate(null)} /> : null}
    </div>
  );
}

function MenuButton({ icon, children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: React.ReactNode }) {
  return <button type="button" role="menuitem" className={menuItemClass()} {...props}>{icon}{children}</button>;
}
