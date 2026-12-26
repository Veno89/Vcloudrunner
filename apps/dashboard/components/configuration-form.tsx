'use client';

import { useMemo, useState, useTransition } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { ProjectServiceDefinition, ProjectSourceType } from '@vcloudrunner/shared-types';

import { saveProjectServices } from '@/app/hosting-actions';
import { BuildFields, ResourceFields, StorageFields, TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import { fromDraft, newDraft, toDraft, type ServiceDraft } from '@/lib/configuration';
import { resourcePresets } from '@/lib/launch-plan';

interface ConfigurationFormProps {
  project: { id: string; name: string; services: ProjectServiceDefinition[]; sourceType: ProjectSourceType };
  dockerMemoryBytes: number | null;
}

const SUMMARY = 'w-fit rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ConfigurationForm({ project, dockerMemoryBytes }: ConfigurationFormProps) {
  const presets = useMemo(() => resourcePresets(dockerMemoryBytes), [dockerMemoryBytes]);
  const [name, setName] = useState(project.name);
  const [drafts, setDrafts] = useState<ServiceDraft[]>(() => project.services.map(toDraft));
  const [pending, startTransition] = useTransition();
  const update = (id: number, values: Partial<ServiceDraft>) => setDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...values } : draft)));
  const fromImage = project.sourceType === 'image';

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveProjectServices(project.id, drafts.map(fromDraft), name.trim());
      if (result.ok) toast.success('Saved'); else toast.error(result.message);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-5">
      {drafts.map((draft) => (
        <fieldset key={draft.id} aria-label={draft.name || 'New service'} className="space-y-5 rounded-lg border bg-card px-5 py-5">
          {drafts.length > 1 ? <p className="font-medium">{draft.name || 'New service'}{draft.image ? <span className="ml-2 text-sm font-normal text-muted-foreground">{draft.image}</span> : null}</p> : null}
          <ResourceFields value={draft} onChange={(value) => update(draft.id, value)} presets={presets} name={`service-${draft.id}`} />
          <StorageFields value={draft} onChange={(value) => update(draft.id, value)} />
          <details open={!draft.original}>
            <summary className={SUMMARY}>Advanced</summary>
            <div className="mt-4 space-y-5">
              {!draft.image ? (
                <div className="grid gap-4 sm:grid-cols-3">
                  {drafts.length > 1 || !draft.original ? <TextField label="Service name" value={draft.name} onChange={(value) => update(draft.id, { name: value })} required hint="Lowercase letters, digits and dashes." /> : null}
                  {!fromImage ? <TextField label="Folder in the project" mono value={draft.sourceRoot === '.' ? '' : draft.sourceRoot} onChange={(sourceRoot) => update(draft.id, { sourceRoot: sourceRoot || '.' })} placeholder="The whole project" /> : null}
                  <div>
                    <label htmlFor={`role-${draft.id}`} className="field-label">Role</label>
                    <select id={`role-${draft.id}`} value={draft.kind === 'worker' ? 'worker' : draft.exposure} onChange={(event) => update(draft.id, event.target.value === 'worker' ? { kind: 'worker', exposure: 'internal' } : { kind: 'web', exposure: event.target.value as 'public' | 'internal' })} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <option value="public">Web page with an address</option>
                      <option value="internal">Only for other services of this project</option>
                      <option value="worker">Background worker</option>
                    </select>
                  </div>
                </div>
              ) : null}
              {fromImage || draft.image ? <div className="max-w-xs"><TextField label="Port inside the application" type="number" value={String(draft.port)} onChange={(port) => update(draft.id, { port: Number(port) })} /></div>
                : draft.build ? <BuildFields value={draft} onChange={(value) => update(draft.id, value)} />
                  : <div className="space-y-3"><p className="text-sm text-muted-foreground">The type of application is detected during each deployment.</p><Button type="button" size="sm" variant="outline" onClick={() => update(draft.id, { build: { kind: 'node', installCommand: 'npm ci --include=dev', buildCommand: 'npm run build', startCommand: 'npm run start' } })}>Set it by hand</Button></div>}
              {drafts.length > 1 ? <Button type="button" size="sm" variant="ghost" onClick={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))}><Trash2 className="h-3.5 w-3.5" />Remove service</Button> : null}
            </div>
          </details>
        </fieldset>
      ))}

      <details>
        <summary className={SUMMARY}>Name and services</summary>
        <div className="mt-4 space-y-4">
          <div className="max-w-sm"><TextField label="Name of the application" value={name} onChange={setName} required hint="The address stays the same." /></div>
          {!fromImage && drafts.length < 12 ? <Button type="button" variant="outline" size="sm" onClick={() => setDrafts((current) => [...current, newDraft(current)])}><Plus className="h-3.5 w-3.5" />Add service</Button> : null}
        </div>
      </details>

      <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
    </form>
  );
}
