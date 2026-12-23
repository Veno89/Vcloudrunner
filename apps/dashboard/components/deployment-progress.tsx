import { Check, Circle, Loader2 } from 'lucide-react';
import { DEPLOYMENT_STAGES } from '@vcloudrunner/shared-types';

import { STAGE_LABELS } from '@/lib/app-state';
import type { DeploymentSummary } from '@/lib/hosting';
import { cn } from '@/lib/utils';

export function DeploymentProgress({ deployment }: { deployment: DeploymentSummary }) {
  const current = deployment.status === 'queued' ? -1 : DEPLOYMENT_STAGES.indexOf(deployment.stage ?? 'preparing');

  return (
    <ol className="space-y-1.5" aria-label="Progress">
      {deployment.status === 'queued' ? <li role="status" className="flex items-center gap-2.5 text-sm"><Loader2 className="h-4 w-4 animate-spin text-primary" />Waiting for another deployment to finish</li> : null}
      {DEPLOYMENT_STAGES.filter((stage) => stage !== 'ready').map((stage, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={stage} aria-current={active ? 'step' : undefined} className={cn('flex items-center gap-2.5 text-sm', active ? 'font-medium' : done ? 'text-foreground/80' : 'text-muted-foreground')}>
            {done ? <Check className="h-4 w-4 text-success" aria-label="Done" /> : active ? <Loader2 className="h-4 w-4 animate-spin text-primary" aria-label="In progress" /> : <Circle className="h-4 w-4 opacity-40" aria-hidden="true" />}
            {STAGE_LABELS[stage]}
          </li>
        );
      })}
    </ol>
  );
}
