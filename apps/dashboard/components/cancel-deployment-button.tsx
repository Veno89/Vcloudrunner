'use client';

import { useTransition } from 'react';
import { toast } from 'sonner';

import { cancelProjectDeployment } from '@/app/hosting-actions';
import { Button } from '@/components/ui/button';

export function CancelDeploymentButton({ projectId, deploymentId }: { projectId: string; deploymentId: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => startTransition(async () => {
      const result = await cancelProjectDeployment(projectId, deploymentId);
      if (result.ok) toast.success('The deployment is being cancelled'); else toast.error(result.message);
    })}>Cancel deployment</Button>
  );
}
