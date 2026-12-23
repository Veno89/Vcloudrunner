'use client';

import { useState, useTransition } from 'react';
import { Eye, EyeOff, Loader2, Plus, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';

import { importSettings, removeSetting, revealSetting, saveSetting } from '@/app/hosting-actions';
import { Notice } from '@/components/notice';
import { RetryButton } from '@/components/retry-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface SettingsEditorProps {
  projectId: string;
  settings: Array<{ key: string; updatedAt: string }>;
  /** When the running version was deployed. Later changes need an update to take effect. */
  deployedAt: string | null;
}

export function SettingsEditor({ projectId, settings, deployedAt }: SettingsEditorProps) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [importText, setImportText] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const changed = deployedAt !== null && settings.some((setting) => Date.parse(setting.updatedAt) > Date.parse(deployedAt));

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveSetting(projectId, key.trim(), value);
      if (result.ok) {
        toast.success(`${key.trim()} was saved`);
        setKey('');
        setValue('');
      } else {
        toast.error(result.message);
      }
    });
  };
  const runImport = () => startTransition(async () => {
    const result = await importSettings(projectId, importText ?? '');
    if (result.ok) {
      toast.success(`${result.data.imported} settings were imported${result.data.skipped > 0 ? `, ${result.data.skipped} lines were skipped` : ''}`);
      setImportText(null);
    } else {
      toast.error(result.message);
    }
  });

  return (
    <div className="space-y-6">
      <p className="max-w-prose text-sm text-muted-foreground">Passwords, keys and addresses that the application reads when it starts. Developers call them environment variables. They are stored encrypted.</p>
      {changed ? <Notice level="info" title="Update the application to use the changed settings" actions={<RetryButton projectId={projectId} fromFolder={false} />}>The running version still uses the earlier values.</Notice> : null}

      <form onSubmit={add} className="flex flex-wrap items-end gap-2.5">
        <div className="min-w-48 flex-1"><label htmlFor="new-key" className="field-label">Name</label><Input id="new-key" required value={key} spellCheck={false} autoComplete="off" pattern="[A-Za-z_][A-Za-z0-9_]*" title="Letters, digits and underscores" placeholder="SMTP_PASSWORD" className="h-9 font-mono text-[0.8125rem]" onChange={(event) => setKey(event.target.value)} /></div>
        <div className="min-w-56 flex-[1.5]"><label htmlFor="new-value" className="field-label">Value</label><Input id="new-value" value={value} spellCheck={false} autoComplete="off" className="h-9 font-mono text-[0.8125rem]" onChange={(event) => setValue(event.target.value)} /></div>
        <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}Save</Button>
      </form>

      {settings.length === 0 ? <Notice title="There are no settings yet">Add one above, or import the contents of a .env file.</Notice> : (
        <ul className="divide-y rounded-lg border bg-card">
          {settings.map((setting) => <SettingRow key={setting.key} projectId={projectId} name={setting.key} />)}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => setImportText((text) => (text === null ? '' : null))}><Upload className="h-3.5 w-3.5" />Import a .env file</Button>
        {settings.length > 0 ? <Button asChild size="sm" variant="ghost"><a href={`/api/env-export?projectId=${projectId}`} download=".env">Export</a></Button> : null}
      </div>
      {importText !== null ? (
        <div className="space-y-2">
          <label htmlFor="import" className="field-label">Contents of the file</label>
          <textarea id="import" value={importText} onChange={(event) => setImportText(event.target.value)} rows={8} spellCheck={false} placeholder={'SMTP_HOST=mail.example.com\nSMTP_PASSWORD=...'} className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          <Button type="button" size="sm" disabled={pending || importText.trim() === ''} onClick={runImport}>Import</Button>
        </div>
      ) : null}
    </div>
  );
}

function SettingRow({ projectId, name }: { projectId: string; name: string }) {
  const [value, setValue] = useState<string | null>(null);
  const [original, setOriginal] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  const toggle = () => {
    if (value !== null) {
      setValue(null);
      return;
    }
    startTransition(async () => {
      const result = await revealSetting(projectId, name);
      if (result.ok) {
        setValue(result.data);
        setOriginal(result.data);
      } else {
        toast.error(result.message);
      }
    });
  };

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
      <span className="min-w-40 flex-1 break-all font-mono text-[0.8125rem]">{name}</span>
      {value === null
        ? <span className="flex-[1.5] select-none text-muted-foreground" aria-label="Hidden value">••••••••</span>
        : <Input aria-label={`Value of ${name}`} value={value} spellCheck={false} className="h-8 min-w-48 flex-[1.5] font-mono text-[0.8125rem]" onChange={(event) => setValue(event.target.value)} />}
      <span className="flex items-center gap-1">
        {value !== null && value !== original ? (
          <Button type="button" size="sm" disabled={pending} onClick={() => startTransition(async () => {
            const result = await saveSetting(projectId, name, value);
            if (result.ok) { toast.success(`${name} was saved`); setValue(null); } else { toast.error(result.message); }
          })}>Save</Button>
        ) : null}
        <Button type="button" variant="ghost" size="icon" disabled={pending} aria-label={value === null ? `Show ${name}` : `Hide ${name}`} title={value === null ? 'Show and edit' : 'Hide'} onClick={toggle}>{value === null ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}</Button>
        {confirming ? (
          <>
            <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => startTransition(async () => {
              const result = await removeSetting(projectId, name);
              if (result.ok) toast.success(`${name} was deleted`); else toast.error(result.message);
              setConfirming(false);
            })}>Delete</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>Keep</Button>
          </>
        ) : <Button type="button" variant="ghost" size="icon" aria-label={`Delete ${name}`} title="Delete" onClick={() => setConfirming(true)}><Trash2 className="h-4 w-4" /></Button>}
      </span>
    </li>
  );
}
