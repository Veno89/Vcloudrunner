'use client';

import { useId } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ServiceBuildConfig, ServiceVolume } from '@vcloudrunner/shared-types';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { ResourcePreset } from '@/lib/launch-plan';
import { cn } from '@/lib/utils';

export interface EditableService {
  kind: 'web' | 'worker';
  build?: ServiceBuildConfig;
  port: number;
  memoryMb: number;
  cpuMillicores: number;
  volumes: ServiceVolume[];
}

interface FieldsProps {
  value: EditableService;
  onChange: (value: EditableService) => void;
}

export function TextField({ label, hint, value, onChange, placeholder, type = 'text', mono, required }: {
  label: string; hint?: string; value: string; onChange: (value: string) => void; placeholder?: string; type?: string; mono?: boolean; required?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      <Input id={id} type={type} value={value} placeholder={placeholder} required={required} spellCheck={false} aria-describedby={hint ? `${id}-hint` : undefined} className={cn(mono && 'font-mono text-[0.8125rem]')} onChange={(event) => onChange(event.target.value)} />
      {hint ? <p id={`${id}-hint`} className="field-hint">{hint}</p> : null}
    </div>
  );
}

export function ResourceFields({ value, onChange, presets, name }: FieldsProps & { presets: ResourcePreset[]; name: string }) {
  const current = presets.find((preset) => preset.memoryMb === value.memoryMb && preset.cpuMillicores === value.cpuMillicores);

  return (
    <fieldset>
      <legend className="field-label">Memory and processor</legend>
      <div className="flex flex-wrap gap-2">
        {presets.map((preset) => (
          <label key={preset.id} className={cn('cursor-pointer rounded-md border px-3 py-2 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring', current?.id === preset.id ? 'border-primary bg-primary/10' : 'hover:bg-accent')}>
            <input type="radio" name={`${name}-preset`} className="sr-only" checked={current?.id === preset.id} onChange={() => onChange({ ...value, memoryMb: preset.memoryMb, cpuMillicores: preset.cpuMillicores })} />
            <span className="block font-medium">{preset.label}</span>
            <span className="tabular block text-xs text-muted-foreground">{preset.memoryMb} MB, {preset.cpuMillicores / 1000} CPU</span>
          </label>
        ))}
        <div className={cn('rounded-md border px-3 py-2', !current && 'border-primary bg-primary/10')}>
          <span className="block text-sm font-medium">Custom</span>
          <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Input aria-label="Memory in MB" type="number" min={64} step={64} value={value.memoryMb} className="h-7 w-20" onChange={(event) => onChange({ ...value, memoryMb: Number(event.target.value) })} /> MB
            <Input aria-label="Processors" type="number" min={0.1} step={0.1} value={value.cpuMillicores / 1000} className="h-7 w-16" onChange={(event) => onChange({ ...value, cpuMillicores: Math.round(Number(event.target.value) * 1000) })} /> CPU
          </span>
        </div>
      </div>
      <p className="field-hint">These are limits, not reservations. An application that needs more memory is stopped, so other programs keep working.</p>
    </fieldset>
  );
}

export function StorageFields({ value, onChange }: FieldsProps) {
  const update = (index: number, volume: Partial<ServiceVolume>) =>
    onChange({ ...value, volumes: value.volumes.map((item, position) => (position === index ? { ...item, ...volume } : item)) });

  return (
    <fieldset>
      <legend className="field-label">Folders to keep</legend>
      <p className="mb-2 text-xs text-muted-foreground">Files an application writes are lost with every update, except in these folders. Use them for uploads, game data or SQLite databases.</p>
      <div className="space-y-2">
        {value.volumes.map((volume, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input aria-label="Name" value={volume.name} placeholder="uploads" className="w-36" onChange={(event) => update(index, { name: event.target.value })} />
            <Input aria-label="Folder inside the application" value={volume.mountPath} placeholder="/app/uploads" className="min-w-0 flex-1 font-mono text-[0.8125rem]" onChange={(event) => update(index, { mountPath: event.target.value })} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${volume.name || 'folder'}`} onClick={() => onChange({ ...value, volumes: value.volumes.filter((_, position) => position !== index) })}><Trash2 className="h-4 w-4" /></Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...value, volumes: [...value.volumes, { name: '', mountPath: '/app/' }] })}><Plus className="h-3.5 w-3.5" />Add folder</Button>
      </div>
    </fieldset>
  );
}

const KINDS: Array<[ServiceBuildConfig['kind'], string]> = [
  ['static', 'Website files'],
  ['node', 'Node.js application'],
  ['python', 'Python application'],
  ['dockerfile', 'Own Dockerfile']
];

export function BuildFields({ value, onChange }: FieldsProps) {
  const kindId = useId();
  const build = value.build;
  if (!build) {
    return null;
  }
  const set = (values: Partial<ServiceBuildConfig>) => {
    const next = { ...build, ...values };
    for (const key of Object.keys(next) as Array<keyof ServiceBuildConfig>) {
      if (next[key] === '' || (Array.isArray(next[key]) && (next[key] as unknown[]).length === 0)) {
        delete next[key];
      }
    }
    onChange({ ...value, build: next });
  };

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div>
        <label htmlFor={kindId} className="field-label">Type</label>
        <select id={kindId} value={build.kind} onChange={(event) => set({ kind: event.target.value as ServiceBuildConfig['kind'] })} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {KINDS.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select>
      </div>
      {value.kind === 'web' ? <TextField label="Port inside the application" type="number" value={String(value.port)} onChange={(port) => onChange({ ...value, port: Number(port) })} hint="The port the application listens on. It also receives it as PORT." /> : null}

      {build.kind === 'dockerfile' ? (
        <>
          <TextField label="Dockerfile" mono value={build.dockerfilePath ?? ''} onChange={(dockerfilePath) => set({ dockerfilePath })} placeholder="Dockerfile" />
          <TextField label="Build stage" mono value={build.dockerfileTarget ?? ''} onChange={(dockerfileTarget) => set({ dockerfileTarget })} hint="Only for Dockerfiles with several stages." />
        </>
      ) : (
        <>
          <TextField label={build.kind === 'python' ? 'Python version' : 'Node.js version'} value={build.runtimeVersion ?? ''} onChange={(runtimeVersion) => set({ runtimeVersion })} placeholder="Automatic" />
          <TextField label="Install command" mono value={build.installCommand ?? ''} onChange={(installCommand) => set({ installCommand })} placeholder="None" />
          {build.kind !== 'python' ? <TextField label="Build command" mono value={build.buildCommand ?? ''} onChange={(buildCommand) => set({ buildCommand })} placeholder="None" /> : null}
          {build.kind === 'static'
            ? <TextField label="Folder with the finished website" mono value={build.outputDirectory ?? ''} onChange={(outputDirectory) => set({ outputDirectory })} placeholder="dist" />
            : <TextField label="Start command" mono value={build.startCommand ?? ''} onChange={(startCommand) => set({ startCommand })} required />}
          {build.kind !== 'static' ? <TextField label="Command before each start of a new version" mono value={build.releaseCommand ?? ''} onChange={(releaseCommand) => set({ releaseCommand })} placeholder="None" hint="For example database migrations. If it fails, the new version is not used." /> : null}
          {build.kind === 'static' ? (
            <label className="flex items-start gap-2 pt-7 text-sm">
              <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]" checked={build.spaFallback ?? false} onChange={(event) => set({ spaFallback: event.target.checked })} />
              <span>Send unknown addresses to the start page<span className="block text-xs text-muted-foreground">For websites that handle their pages in the browser.</span></span>
            </label>
          ) : null}
          <TextField label="Additional system packages" mono value={(build.systemPackages ?? []).join(' ')} onChange={(text) => set({ systemPackages: text.split(/\s+/).filter(Boolean) })} placeholder="None" />
        </>
      )}
      {value.kind === 'web' ? <TextField label="Address that must answer" mono value={build.healthCheckPath ?? ''} onChange={(healthCheckPath) => set({ healthCheckPath })} placeholder="/" hint="A new version is only used after this address answers without an error." /> : null}
    </div>
  );
}
