'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { deleteProjectAction } from '@/app/hosting-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function DeleteProject({ projectId, projectName, databaseCount, hasStorage }: { projectId: string; projectName: string; databaseCount: number; hasStorage: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [deleteData, setDeleteData] = useState(false);
  const [pending, startTransition] = useTransition();

  return (
    <section aria-labelledby="delete" className="space-y-3 border-t pt-6">
      <h2 id="delete" className="text-sm font-semibold">Delete project</h2>
      <p className="max-w-prose text-sm text-muted-foreground">
        Removes the application, its versions and its settings from this server.
        {databaseCount > 0 ? ` ${databaseCount === 1 ? 'Its database is' : `Its ${databaseCount} databases are`} deleted as well. Create a backup first if you may need the data.` : ''} The original project folder is never touched.
      </p>
      {!open ? <Button type="button" variant="outline" className="text-danger" onClick={() => setOpen(true)}>Delete project</Button> : (
        <form
          className="max-w-md space-y-3 rounded-lg border border-danger/40 px-4 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            startTransition(async () => {
              const result = await deleteProjectAction(projectId, deleteData);
              if (result.ok) {
                toast.success(`${projectName} was deleted`);
                router.push('/projects');
              } else {
                toast.error(result.message);
              }
            });
          }}
        >
          <label htmlFor="confirm" className="field-label">Type <span className="font-semibold">{projectName}</span> to confirm</label>
          <Input id="confirm" value={confirmation} autoComplete="off" onChange={(event) => setConfirmation(event.target.value)} />
          {hasStorage ? (
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]" checked={deleteData} onChange={(event) => setDeleteData(event.target.checked)} />Also delete the files the application stored</label>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" variant="destructive" disabled={pending || confirmation !== projectName}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Delete for good</Button>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </section>
  );
}
