'use client';

import { useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { cleanUpStorage, removeLeftoverFiles } from '@/app/hosting-actions';
import { Button } from '@/components/ui/button';

export function CleanUpButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button" variant="outline" size="sm" disabled={pending}
      onClick={() => startTransition(async () => {
        const result = await cleanUpStorage();
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        const total = result.data.versions + result.data.networks + result.data.copies;
        toast.success(total === 0 ? 'There was nothing to remove' : `${total} ${total === 1 ? 'leftover was' : 'leftovers were'} removed`);
      })}
    >
      {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Remove leftovers
    </Button>
  );
}

export function RemoveFilesButton({ volume, description }: { volume: string; description: string }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  if (!confirming) {
    return <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)}>Delete</Button>;
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="text-sm">Delete {description} forever?</span>
      <Button
        type="button" variant="destructive" size="sm" disabled={pending}
        onClick={() => startTransition(async () => {
          const result = await removeLeftoverFiles(volume);
          if (result.ok) toast.success('The files were deleted');
          else toast.error(result.message);
        })}
      >
        {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Delete files
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setConfirming(false)}>Keep</Button>
    </span>
  );
}
