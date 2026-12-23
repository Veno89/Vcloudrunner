'use client';

import { useMemo, useState, useTransition } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { ProjectServiceDefinition, ProjectSourceType } from '@vcloudrunner/shared-types';

import { saveProjectServices } from '@/app/hosting-actions';
import { Notice } from '@/components/notice';
import { RetryButton } from '@/components/retry-button';
import { BuildFields, ResourceFields, StorageFields, TextField, type EditableService } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import { resourcePresets } from '@/lib/launch-plan';

interface ConfigurationFormProps {
  project: { id: string; name: string; services: ProjectServiceDefinition[]; sourceType: ProjectSourceType };
  dockerMemoryBytes: number | null;
}

interface ServiceDraft extends EditableService {
  id: number;
  name: string;
  exposure: ProjectServiceDefinition['exposure'];
  sourceRoot: string;
  original?: ProjectServiceDefinition;
}

const DEFAULT_PORT = 3000;

function toDraft(service: ProjectServiceDefinition, id: number): ServiceDraft {
  return {
    id, name: service.name, kind: service.kind, exposure: service.exposure, sourceRoot: service.sourceRoot, original: service,
    ...(service.build ? { build: service.build } : {}),
    port: service.runtime?.containerPort ?? DEFAULT_PORT,
    memoryMb: service.runtime?.memoryMb ?? 512,
    cpuMillicores: service.runtime?.cpuMillicores ?? 500,
    volumes: service.volumes ?? []
  };
}

export function ConfigurationForm({ project, dockerMemoryBytes }: ConfigurationFormProps) {
  const presets = useMemo(() => resourcePresets(dockerMemoryBytes), [dockerMemoryBytes]);
  const [name, setName] = useState(project.name);
  const [drafts, setDrafts] = useState<ServiceDraft[]>(() => project.services.map(toDraft));
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const update = (id: number, values: Partial<ServiceDraft>) => setDrafts((current) => current.map((draft) => (draft.id === id ? { ...draft, ...values } : draft)));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const services = drafts.map((draft): ProjectServiceDefinition => ({
        name: draft.name.trim(),
        kind: draft.kind,
        exposure: draft.exposure,
        sourceRoot: draft.sourceRoot.trim().replace(/^\/+|\/+$/g, '') || '.',
        ...(draft.build ? { build: draft.build } : {}),
        runtime: { ...draft.original?.runtime, containerPort: draft.port, memoryMb: draft.memoryMb, cpuMillicores: draft.cpuMillicores },
        ...(draft.volumes.some((volume) => volume.name) ? { volumes: draft.volumes.filter((volume) => volume.name) } : {})
      }));
      const result = await saveProjectServices(project.id, services, name.trim());
      if (result.ok) {
        setSaved(true);
        toast.success('The configuration was saved');
      } else {
        toast.error(result.message);
      }
    });
  };

  return (
    <form onSubmit={submit} onChange={() => setSaved(false)} className="space-y-8">
      <div className="max-w-sm"><TextField label="Name" value={name} onChange={setName} required /></div>

      {drafts.map((draft) => (
        <section key={draft.id} aria-label={draft.name} className="space-y-5 rounded-lg border bg-card px-5 py-5">
          <div className="grid gap-4 sm:grid-cols-3">
            {drafts.length > 1 || !draft.original ? <TextField label="Service name" value={draft.name} onChange={(value) => update(draft.id, { name: value })} required hint="Lowercase letters, digits and dashes." /> : null}
            {project.sourceType !== 'image' ? <TextField label="Folder in the project" mono value={draft.sourceRoot === '.' ? '' : draft.sourceRoot} onChange={(sourceRoot) => update(draft.id, { sourceRoot: sourceRoot || '.' })} placeholder="The whole project" /> : null}
            <div>
              <label htmlFor={`role-${draft.id}`} className="field-label">Role</label>
              <select id={`role-${draft.id}`} value={draft.kind === 'worker' ? 'worker' : draft.exposure} onChange={(event) => update(draft.id, event.target.value === 'worker' ? { kind: 'worker', exposure: 'internal' } : { kind: 'web', exposure: event.target.value as 'public' | 'internal' })} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <option value="public">Web page with an address</option>
                <option value="internal">Only for other services of this project</option>
                <option value="worker">Background worker</option>
              </select>
            </div>
          </div>
          <ResourceFields value={draft} onChange={(value) => update(draft.id, value)} presets={presets} name={`service-${draft.id}`} />
          <StorageFields value={draft} onChange={(value) => update(draft.id, value)} />
          {project.sourceType !== 'image' ? (
            <details className="group">
              <summary className="rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Advanced</summary>
              <div className="mt-4 space-y-3">
                {draft.build
                  ? <BuildFields value={draft} onChange={(value) => update(draft.id, value)} />
                  : <><p className="text-sm text-muted-foreground">The type of application is detected during each deployment.</p><Button type="button" size="sm" variant="outline" onClick={() => update(draft.id, { build: { kind: 'node', installCommand: 'npm ci --include=dev', buildCommand: 'npm run build', startCommand: 'npm run start' } })}>Set it by hand</Button></>}
              </div>
            </details>
          ) : <TextField label="Port inside the application" type="number" value={String(draft.port)} onChange={(port) => update(draft.id, { port: Number(port) })} />}
          {drafts.length > 1 ? <Button type="button" size="sm" variant="ghost" onClick={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))}><Trash2 className="h-3.5 w-3.5" />Remove service</Button> : null}
        </section>
      ))}

      {project.sourceType !== 'image' && drafts.length < 12 ? (
        <Button type="button" variant="outline" size="sm" onClick={() => setDrafts((current) => [...current, { id: Math.max(...current.map((draft) => draft.id)) + 1, name: '', kind: 'web', exposure: 'internal', sourceRoot: '.', port: DEFAULT_PORT, memoryMb: 512, cpuMillicores: 1000, volumes: [] }])}><Plus className="h-3.5 w-3.5" />Add service</Button>
      ) : null}

      <div className="space-y-3">
        <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save configuration</Button>
        {saved ? <Notice title="Update the application to use the new configuration" actions={<RetryButton projectId={project.id} fromFolder={false} />}>The running version keeps its earlier configuration until then.</Notice> : null}
      </div>
    </form>
  );
}
