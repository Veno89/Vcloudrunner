import { CheckCircle2, CircleDashed, CircleSlash, HelpCircle, Loader2, PauseCircle, TriangleAlert, XCircle, type LucideIcon } from 'lucide-react';

import type { AppStatus, AppStatusKey, StatusTone } from '@/lib/app-state';
import { cn } from '@/lib/utils';

/** Every status has its own shape, so it can be told apart without seeing colours. */
const ICONS: Record<AppStatusKey, LucideIcon> = {
  running: CheckCircle2,
  starting: Loader2,
  building: Loader2,
  updating: Loader2,
  stopped: PauseCircle,
  'not-deployed': CircleDashed,
  failed: XCircle,
  unhealthy: TriangleAlert,
  silent: CircleSlash,
  offline: CircleSlash,
  unknown: HelpCircle
};

export const TONE_TEXT: Record<StatusTone, string> = {
  good: 'text-success',
  busy: 'text-primary',
  idle: 'text-muted-foreground',
  warning: 'text-warning',
  bad: 'text-danger'
};

export function StatusIndicator({ status, className }: { status: AppStatus; className?: string }) {
  const Icon = ICONS[status.key];

  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium', className)} title={status.explanation}>
      <Icon className={cn('h-4 w-4 shrink-0', TONE_TEXT[status.tone], status.tone === 'busy' && 'animate-spin')} aria-hidden="true" />
      {status.label}
    </span>
  );
}
