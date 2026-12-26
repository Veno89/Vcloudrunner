'use client';

import { useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { changeSource } from '@/app/hosting-actions';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';

type Source = { type: 'image'; image: string } | { type: 'git'; repositoryUrl: string; branch: string };

/** Where the next version comes from: another branch, a moved repository, or a newer image. */
export function SourceForm({ projectId, source }: { projectId: string; source: Source }) {
  const [value, setValue] = useState(source);
  const [pending, startTransition] = useTransition();
  const changed = JSON.stringify(value) !== JSON.stringify(source);

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await changeSource(projectId, value.type === 'image' ? { image: value.image.trim() } : { repositoryUrl: value.repositoryUrl.trim(), branch: value.branch.trim() });
          if (result.ok) toast.success('Saved'); else toast.error(result.message);
        });
      }}
    >
      {value.type === 'image'
        ? <TextField label="Docker image" mono required value={value.image} onChange={(image) => setValue({ ...value, image })} hint="For a newer version, change the part after the colon, for example ghost:5-alpine to ghost:6-alpine. Make a backup first." />
        : (
            <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <TextField label="Git repository" mono required value={value.repositoryUrl} onChange={(repositoryUrl) => setValue({ ...value, repositoryUrl })} />
              <TextField label="Branch" mono required value={value.branch} onChange={(branch) => setValue({ ...value, branch })} />
            </div>
          )}
      <Button type="submit" size="sm" variant={changed ? 'default' : 'outline'} disabled={pending || !changed}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
    </form>
  );
}
