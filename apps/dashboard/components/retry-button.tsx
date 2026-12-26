'use client';

import { useTransition } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';

import { deployProject } from '@/app/hosting-actions';
import { FolderProblem } from '@/components/folder-update';
import { Button } from '@/components/ui/button';
import { describeImport } from '@/lib/folder-import-text';
import { useFolderImport } from '@/lib/use-folder-import';

export function RetryButton({ projectId, fromFolder }: { projectId: string; fromFolder: boolean }) {
  const [pending, startTransition] = useTransition();
  const folder = useFolderImport(() => undefined);
  const working = folder.state.phase === 'working';

  return (
    <>
      <Button
        type="button" size="sm" disabled={pending || working}
        onClick={() => {
          if (fromFolder) {
            void folder.start({ projectId, evenIfUnchanged: true });
            return;
          }
          startTransition(async () => {
            const result = await deployProject(projectId);
            if (!result.ok) toast.error(result.message);
          });
        }}
      >
        {pending || working ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        {folder.state.phase === 'working' ? describeImport(folder.state.current) : fromFolder ? 'Try again with the current folder' : 'Try again'}
      </Button>
      {folder.state.phase === 'error' ? <div className="basis-full"><FolderProblem folder={folder} /></div> : null}
    </>
  );
}
