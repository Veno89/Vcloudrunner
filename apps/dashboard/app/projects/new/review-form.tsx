'use client';

import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronDown, Loader2, Rocket } from 'lucide-react';
import type { ServiceCandidate } from '@vcloudrunner/project-analyzer';

import { launchProject } from '@/app/hosting-actions';
import { Notice } from '@/components/notice';
import { BuildFields, ResourceFields, StorageFields, TextField, type EditableService } from '@/components/service-fields';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { checkCapacity, type CapacitySource } from '@/lib/capacity';
import { formatBytes } from '@/lib/format';
import type { FolderImport } from '@/lib/hosting';
import {
  comesFromServer,
  missingSettings,
  planSettings,
  resourcePresets,
  suggestedPreset,
  toLaunchSettings,
  toServices,
  type NewServers,
  type PlannedSetting,
  type SettingChoice
} from '@/lib/launch-plan';
import { cn } from '@/lib/utils';

const CHOICE_LABELS: Record<SettingChoice, string> = {
  database: 'From the new database',
  redis: 'From the new Redis server',
  folder: 'From the .env file in the folder',
  generated: 'Create a secure random value',
  'app-url': 'Address of this application',
  value: 'Enter a value',
  skip: 'Leave out'
};

interface ReviewFormProps {
  source: FolderImport;
  capacity: CapacitySource;
  onBack: () => void;
}

export function ReviewForm({ source, capacity, onBack }: ReviewFormProps) {
  const router = useRouter();
  const analysis = source.analysis!;
  // Happens when the folder around the project was chosen, which is easy to do in the folder window.
  const onlyInSubfolder = analysis.candidates.length === 1 && analysis.candidates[0]!.root !== '.' ? analysis.candidates[0]!.root : null;
  const presets = useMemo(() => resourcePresets(capacity.system?.docker.memoryBytes ?? null), [capacity]);
  const [name, setName] = useState(analysis.suggestedName);
  const [selected, setSelected] = useState<string[]>(analysis.recommended);
  const [services, setServices] = useState<Record<string, EditableService>>(() => Object.fromEntries(analysis.candidates.map((candidate) => {
    const preset = presets.find((item) => item.id === suggestedPreset(candidate))!;
    return [candidate.id, { kind: candidate.kind, build: candidate.build, port: candidate.port, volumes: candidate.volumes, memoryMb: preset.memoryMb, cpuMillicores: preset.cpuMillicores }];
  })));
  const [createDatabase, setCreateDatabase] = useState(Boolean(analysis.database?.required));
  const [createRedis, setCreateRedis] = useState(Boolean(analysis.redis?.required));
  const [settings, setSettings] = useState<PlannedSetting[]>(() => planSettings(source));
  const [error, setError] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const [pending, startTransition] = useTransition();

  const chosen = analysis.candidates.filter((candidate) => selected.includes(candidate.id));
  const warnings = checkCapacity(capacity, chosen.map((candidate) => services[candidate.id]!.memoryMb));
  const needsDatabase = analysis.database !== null && chosen.some((candidate) => candidate.build.kind !== 'static');
  const databaseOn = needsDatabase && createDatabase;
  const needsRedis = analysis.redis !== null && chosen.some((candidate) => candidate.build.kind !== 'static');
  const servers = { createDatabase: databaseOn, createRedis: needsRedis && createRedis };
  const relevantSettings = chosen.every((candidate) => candidate.build.kind === 'static') ? settings.filter((setting) => setting.buildTime) : settings;
  const missing = missingSettings(relevantSettings, servers);
  const required = relevantSettings.filter((setting) => setting.required && !comesFromServer(setting, servers));
  const taken = relevantSettings.filter((setting) => !setting.required && setting.choice !== 'skip');
  const optional = relevantSettings.filter((setting) => !setting.required && setting.choice === 'skip');

  const updateSetting = (key: string, values: Partial<PlannedSetting>) =>
    setSettings((current) => current.map((setting) => (setting.key === key ? { ...setting, ...values } : setting)));

  const toggleCandidate = (candidate: ServiceCandidate) => {
    setSelected((current) => {
      if (current.includes(candidate.id)) {
        return current.filter((id) => id !== candidate.id);
      }
      return [...current, candidate.id];
    });
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (missing.length > 0) {
      setShowMissing(true);
      setError(`${missing.length === 1 ? 'One setting is' : `${missing.length} settings are`} still missing: ${missing.join(', ')}`);
      return;
    }
    setError(null);
    startTransition(async () => {
      const edited = chosen.map((candidate) => {
        const service = services[candidate.id]!;
        return { ...candidate, build: service.build!, port: service.port, volumes: service.volumes.filter((volume) => volume.name.trim() !== '') };
      });
      const definitions = toServices(edited, Object.fromEntries(chosen.map((candidate) => [candidate.id, {
        memoryMb: services[candidate.id]!.memoryMb,
        cpuMillicores: services[candidate.id]!.cpuMillicores
      }])));
      const result = await launchProject({
        name: name.trim(),
        source: { type: 'folder', importId: source.id },
        services: definitions,
        settings: toLaunchSettings(relevantSettings, servers),
        databases: databaseOn && analysis.database
          ? [{ name: 'main', envKey: analysis.database.envKey, verifyTls: analysis.database.verifyTls, serviceNames: definitions.filter((service) => service.build?.kind !== 'static').map((service) => service.name) }]
          : [],
        ...(servers.createRedis && analysis.redis ? { redis: { envKey: analysis.redis.envKey } } : {}),
        localHttps: analysis.requiresHttps
      });
      if (result.ok) {
        router.push(`/projects/${result.data.projectId}`);
      } else {
        setError(result.message);
      }
    });
  };

  if (analysis.candidates.length === 0) {
    return (
      <Notice level="warning" title="No supported application was found in this folder" actions={<Button type="button" variant="outline" size="sm" onClick={onBack}>Choose another folder</Button>}>
        Vcloudrunner recognises websites with an index.html file, Node.js and Python projects, and folders with a Dockerfile. If the project is in a subfolder, choose that folder instead.
      </Notice>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-8">
      {source.existingProjects.length > 0 ? (
        <Notice
          level="warning"
          title={`This folder already belongs to ${source.existingProjects.map((project) => project.name).join(' and ')}`}
          actions={<Button asChild variant="outline" size="sm"><Link href={`/projects/${source.existingProjects[0]!.id}`}>Open {source.existingProjects[0]!.name}</Link></Button>}
        >
          To publish changes, open that project and choose Update. Continue here only if you want a second, separate copy.
        </Notice>
      ) : null}

      <section className="space-y-4">
        <div className="max-w-sm"><TextField label="Name" value={name} onChange={setName} required /></div>
        <p className="text-sm text-muted-foreground">
          {source.folderPath}: {source.fileCount.toLocaleString('en')} files, {formatBytes(source.sizeBytes)}.
          {source.report && source.report.withheldFiles > 0 ? ` ${source.report.withheldFiles} private ${source.report.withheldFiles === 1 ? 'file was' : 'files were'} left out (${source.report.privateFiles.slice(0, 3).join(', ')}${source.report.privateFiles.length > 3 ? ' and others' : ''}).` : ''}
          {source.report && source.report.unreadableFiles > 0 ? ` ${source.report.unreadableFiles} files could not be read, because another program uses them.` : ''}
        </p>
      </section>

      <section aria-labelledby="applications" className="space-y-3">
        <div>
          <h2 id="applications" className="text-base font-semibold">{analysis.needsChoice && !onlyInSubfolder ? 'What should run here?' : 'What was found'}</h2>
          {analysis.needsChoice && !onlyInSubfolder ? <p className="text-sm text-muted-foreground">This folder contains several things that can run. The suggestion is selected. Change it if you meant something else.</p> : null}
          {onlyInSubfolder ? <p className="text-sm text-muted-foreground">It is in the subfolder &quot;{onlyInSubfolder}&quot;. If you meant another project, choose the folder of that project itself.</p> : null}
        </div>
        <ul className="divide-y rounded-lg border bg-card">
          {analysis.candidates.map((candidate) => {
            const active = selected.includes(candidate.id);
            const service = services[candidate.id]!;
            const change = (value: EditableService) => setServices((current) => ({ ...current, [candidate.id]: value }));
            return (
              <li key={candidate.id} className="px-4 py-3">
                <label className="flex items-start gap-3">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={active} disabled={analysis.candidates.length === 1} onChange={() => toggleCandidate(candidate)} />
                  <span className="min-w-0">
                    <span className="block font-medium">{candidate.label}</span>
                    <span className="block text-sm text-muted-foreground">{candidate.reasons.join('. ')}.</span>
                  </span>
                </label>
                {active ? (
                  <div className="ml-7 mt-3 space-y-3">
                    {candidate.volumes.length > 0 ? <p className="text-sm">Files in {candidate.volumes.map((volume) => <code key={volume.mountPath} className="rounded bg-muted px-1 py-0.5 text-xs">{volume.mountPath}</code>)} are kept between updates.</p> : null}
                    <details className="group">
                      <summary className="inline-flex list-none items-center gap-1 rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />Advanced</summary>
                      <div className="mt-4 space-y-5 border-l pl-4">
                        <BuildFields value={service} onChange={change} />
                        <ResourceFields value={service} onChange={change} presets={presets} name={candidate.id} />
                        <StorageFields value={service} onChange={change} />
                      </div>
                    </details>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
        {selected.length === 0 ? <p role="alert" className="text-sm text-danger">Select at least one application.</p> : null}
      </section>

      {needsDatabase && analysis.database ? (
        <section aria-labelledby="database" className="space-y-3">
          <h2 id="database" className="text-base font-semibold">Database</h2>
          <label className="flex items-start gap-3 rounded-lg border bg-card px-4 py-3">
            <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={createDatabase} onChange={(event) => setCreateDatabase(event.target.checked)} />
            <span>
              <span className="block font-medium">Create a PostgreSQL database</span>
              <span className="block text-sm text-muted-foreground">{analysis.database.reason}. A user, a password and storage are created, and the application receives the address as {analysis.database.envKey}.</span>
            </span>
          </label>
        </section>
      ) : null}
      {needsRedis && analysis.redis ? (
        <section aria-labelledby="redis" className="space-y-3">
          <h2 id="redis" className="text-base font-semibold">Redis</h2>
          <label className="flex items-start gap-3 rounded-lg border bg-card px-4 py-3">
            <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={createRedis} onChange={(event) => setCreateRedis(event.target.checked)} />
            <span>
              <span className="block font-medium">Create a Redis server</span>
              <span className="block text-sm text-muted-foreground">{analysis.redis.reason}. Only this project can reach it. It needs about 10 MB of memory when it is empty, and the application receives its address as {analysis.redis.envKey}.</span>
            </span>
          </label>
        </section>
      ) : null}

      {relevantSettings.length > 0 ? (
        <section aria-labelledby="settings" className="space-y-3">
          <div>
            <h2 id="settings" className="text-base font-semibold">Settings</h2>
            <p className="text-sm text-muted-foreground">Stored encrypted. Settings marked as public become part of the website, so everyone who opens it can read them.</p>
          </div>
          {required.length > 0 ? <SettingList settings={required} servers={servers} highlight={showMissing ? missing : []} onChange={updateSetting} /> : null}
          {taken.length > 0 ? (
            <details className="group rounded-lg border bg-card" open={required.length === 0 && taken.length <= 6}>
              <summary className="flex list-none items-center gap-2 px-4 py-3 text-sm font-medium"><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />{taken.length} more {taken.length === 1 ? 'setting is' : 'settings are'} filled in</summary>
              <SettingList settings={taken} servers={servers} highlight={[]} onChange={updateSetting} plain />
            </details>
          ) : null}
          {optional.length > 0 ? (
            <details className="group rounded-lg border bg-card">
              <summary className="flex list-none items-center gap-2 px-4 py-3 text-sm font-medium"><ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />{optional.length} optional {optional.length === 1 ? 'setting' : 'settings'}</summary>
              <SettingList settings={optional} servers={servers} highlight={[]} onChange={updateSetting} plain />
            </details>
          ) : null}
        </section>
      ) : null}

      {warnings.length > 0 ? (
        <section aria-label="Room on this computer" className="space-y-2">
          {warnings.map((warning) => <Notice key={warning.id} level={warning.level} title={warning.title}>{warning.detail}</Notice>)}
        </section>
      ) : null}
      {analysis.notices.length > 0 ? (
        <section aria-label="Good to know" className="space-y-2">
          {analysis.notices.map((notice) => <Notice key={notice.code} level={notice.level} title={notice.title}>{notice.detail}</Notice>)}
        </section>
      ) : null}

      <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background px-4 py-4 sm:mx-0 sm:px-0">
        <Button type="submit" size="lg" disabled={pending || selected.length === 0 || name.trim() === ''}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />}{pending ? 'Preparing' : 'Deploy'}
        </Button>
        <Button type="button" variant="ghost" size="lg" disabled={pending} onClick={onBack}>Choose another folder</Button>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      </div>
    </form>
  );
}

function SettingList({ settings, servers, highlight, onChange, plain }: {
  settings: PlannedSetting[];
  servers: NewServers;
  highlight: string[];
  onChange: (key: string, values: Partial<PlannedSetting>) => void;
  plain?: boolean;
}) {
  return (
    <ul className={cn('divide-y', plain ? 'border-t' : 'rounded-lg border bg-card')}>
      {settings.map((setting) => {
        const choices = setting.choices.filter((choice) => !['database', 'redis'].includes(choice) || comesFromServer({ choice }, servers));
        const needsValue = setting.choice === 'value' || (['database', 'redis'].includes(setting.choice) && !comesFromServer(setting, servers));
        return (
          <li key={setting.key} className="grid gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
            <div className="min-w-0">
              <p className="break-all font-mono text-[0.8125rem] font-medium">{setting.key}</p>
              {setting.buildTime ? <p className="text-xs text-warning">Public</p> : null}
              {setting.description ? <p className="line-clamp-3 text-xs text-muted-foreground">{setting.description}</p> : null}
            </div>
            <div className="space-y-2">
              {choices.length > 1 ? (
                <select aria-label={`Source of ${setting.key}`} value={needsValue ? 'value' : setting.choice} onChange={(event) => onChange(setting.key, { choice: event.target.value as SettingChoice })} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {choices.map((choice) => <option key={choice} value={choice}>{CHOICE_LABELS[choice]}</option>)}
                </select>
              ) : null}
              {needsValue ? (
                <Input
                  aria-label={`Value of ${setting.key}`} aria-invalid={highlight.includes(setting.key)} autoComplete="off" spellCheck={false}
                  type={/SECRET|PASS|TOKEN|KEY/.test(setting.key) && !setting.buildTime ? 'password' : 'text'}
                  placeholder={setting.example ? `Example: ${setting.example}` : undefined}
                  className={cn(highlight.includes(setting.key) && 'border-danger')}
                  value={setting.value} onChange={(event) => onChange(setting.key, { value: event.target.value, ...(setting.choice === 'value' ? {} : { choice: 'value' as const }) })}
                />
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
