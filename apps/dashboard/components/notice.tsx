import type { ReactNode } from 'react';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';

import { cn } from '@/lib/utils';

const STYLES = {
  info: { icon: Info, className: 'border-border bg-card', iconClass: 'text-primary' },
  warning: { icon: TriangleAlert, className: 'border-warning/35 bg-warning/[0.07]', iconClass: 'text-warning' },
  error: { icon: CircleAlert, className: 'border-danger/40 bg-danger/[0.08]', iconClass: 'text-danger' }
} as const;

export function Notice({ level = 'info', title, children, actions }: { level?: keyof typeof STYLES; title: string; children?: ReactNode; actions?: ReactNode }) {
  const { icon: Icon, className, iconClass } = STYLES[level];

  return (
    <div role={level === 'error' ? 'alert' : undefined} className={cn('flex gap-3 rounded-lg border px-4 py-3', className)}>
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', iconClass)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {children ? <div className="mt-0.5 text-sm text-muted-foreground">{children}</div> : null}
        {actions ? <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
