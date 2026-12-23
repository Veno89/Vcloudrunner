'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { History, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { rollBackProject } from '@/app/hosting-actions';
import { Button } from '@/components/ui/button';

export function RollBackButton({ projectId, deploymentId, available }: { projectId: string; deploymentId: string; available: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  if (!available) {
    return <span className="text-xs text-muted-foreground">No longer stored</span>;
  }

  return (
    <Button
      type="button" size="sm" variant="outline" disabled={pending}
      onClick={() => startTransition(async () => {
        const result = await rollBackProject(projectId, deploymentId);
        if (result.ok) {
          toast.success('Going back to this version');
          router.push(`/projects/${projectId}`);
        } else {
          toast.error(result.message);
        }
      })}
    >
      {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <History className="h-3.5 w-3.5" />}Go back to this version
    </Button>
  );
}
