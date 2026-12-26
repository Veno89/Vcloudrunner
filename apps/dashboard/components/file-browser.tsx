'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Download, File, Folder, Loader2, Upload } from 'lucide-react';
import { toast } from 'sonner';

import { LocalTime } from '@/components/local-time';
import { Button } from '@/components/ui/button';
import { formatBytes } from '@/lib/format';

interface Entry {
  name: string;
  type: 'file' | 'folder' | 'other';
  bytes: number;
  modifiedAt: string;
}

/** What an application stored in one folder. Loaded when somebody opens it, because Docker has to look. */
export function FileBrowser({ projectId, service, volume }: { projectId: string; service: string; volume: string }) {
  const [path, setPath] = useState('');
  const [folder, setFolder] = useState<{ entries: Entry[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const address = useCallback((rest: string, values: Record<string, string>) => `/api/projects/${projectId}/files${rest}?${new URLSearchParams({ service, volume, ...values })}`, [projectId, service, volume]);

  const load = useCallback(async () => {
    setError(null);
    const answer = await fetch(address('', { path }), { cache: 'no-store' }).catch(() => null);
    const body = await answer?.json().catch(() => null) as { data?: { entries: Entry[]; more: boolean }; message?: string } | null;
    if (answer?.ok && body?.data) setFolder(body.data);
    else setError(body?.message ?? 'The files could not be loaded.');
  }, [address, path]);

  useEffect(() => {
    setFolder(null);
    void load();
  }, [load]);

  const send = async (file: File) => {
    if (folder?.entries.some((entry) => entry.name === file.name) && !window.confirm(`Replace the file ${file.name}? The current one is lost.`)) return;
    setSending(true);
    const answer = await fetch(address('/content', { path, name: file.name }), { method: 'PUT', body: file }).catch(() => null);
    setSending(false);
    if (answer?.ok) {
      toast.success(`${file.name} was added`);
      await load();
    } else {
      toast.error((await answer?.json().catch(() => null) as { message?: string } | null)?.message ?? 'The file could not be added.');
    }
  };
  const parts = path.split('/').filter(Boolean);
  const inside = (name: string) => [...parts, name].join('/');

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Folder" className="flex flex-wrap items-center gap-0.5 text-sm">
          {['Start', ...parts].map((name, index) => (
            <span key={index} className="flex items-center gap-0.5">
              {index > 0 ? <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" /> : null}
              {index === parts.length ? <span className="px-1 font-medium">{name}</span> : <button type="button" className="rounded-sm px-1 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setPath(parts.slice(0, index).join('/'))}>{name}</button>}
            </span>
          ))}
        </nav>
        <input ref={input} type="file" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void send(file); }} />
        <Button type="button" size="sm" variant="outline" disabled={sending || !folder} onClick={() => input.current?.click()}>{sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}Add file</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      {!folder && !error ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Loading</p> : null}
      {folder ? folder.entries.length === 0 ? <p className="text-sm text-muted-foreground">This folder is empty.</p> : (
        <ul className="divide-y rounded-md border">
          {folder.entries.map((entry) => (
            <li key={entry.name} className="flex items-center gap-3 px-3 py-2 text-sm">
              {entry.type === 'folder' ? <Folder className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : <File className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              {entry.type === 'folder'
                ? <button type="button" className="min-w-0 flex-1 truncate rounded-sm text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setPath(inside(entry.name))}>{entry.name}</button>
                : <span className="min-w-0 flex-1 truncate">{entry.name}</span>}
              <LocalTime value={entry.modifiedAt} className="tabular hidden text-xs text-muted-foreground sm:block" />
              <span className="tabular w-16 text-right text-xs text-muted-foreground">{entry.type === 'file' ? formatBytes(entry.bytes) : ''}</span>
              {entry.type === 'file' ? <Button asChild size="icon" variant="ghost" className="h-7 w-7"><a href={address('/content', { path: inside(entry.name) })} download aria-label={`Download ${entry.name}`} title="Download"><Download className="h-3.5 w-3.5" /></a></Button> : <span className="w-7" />}
            </li>
          ))}
        </ul>
      ) : null}
      {folder?.more ? <p className="text-xs text-muted-foreground">Only the first 500 are shown.</p> : null}
      <p className="text-xs text-muted-foreground">Stop the application first when you replace a file that it is using, such as a database file.</p>
    </div>
  );
}
