'use client';

import { useTransition, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import type { ActionResult } from '@/app/hosting-actions';
import { Button, type ButtonProps } from '@/components/ui/button';

/** A button that runs a server action, shows that it works, and says how it ended. */
export function ActionButton({ action, success, onSuccess, children, ...props }: Omit<ButtonProps, 'onClick' | 'action'> & {
  action: () => Promise<ActionResult<unknown>>;
  success?: string;
  onSuccess?: () => void;
  children: ReactNode;
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button" {...props} disabled={pending || props.disabled}
      onClick={() => startTransition(async () => {
        const result = await action();
        if (result.ok) {
          if (success) toast.success(success);
          onSuccess?.();
        } else {
          toast.error(result.message);
        }
      })}
    >
      {pending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}{children}
    </Button>
  );
}
