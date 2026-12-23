'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

import { CopyButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

interface LogLine {
  timestamp: string;
  message: string;
}

const POLL_MS = 3_000;

/** Messages an application writes while it runs. They are read from Docker and not stored again. */
export function RuntimeLogs({ projectId, services }: { projectId: string; services: string[] }) {
  const [service, setService] = useState(services[0]!);
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const [search, setSearch] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  useEffect(() => {
    setLines(null);
  }, [service]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      if (document.visibilityState === 'visible') {
        const response = await fetch(`/api/projects/${projectId}/runtime-logs?service=${encodeURIComponent(service)}&tail=500`, { cache: 'no-store' }).catch(() => null);
        const payload = await response?.json().catch(() => null) as { lines?: LogLine[]; message?: string } | null;
        if (stopped) return;
        if (response?.ok && payload?.lines) {
          setLines(payload.lines);
          setError(null);
        } else {
          setError(payload?.message ?? 'The messages could not be loaded.');
        }
      }
      if (live && !stopped) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [projectId, service, live]);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (lines ?? []).filter((line) => term === '' || line.message.toLowerCase().includes(term));
  }, [lines, search]);

  useEffect(() => {
    if (atEnd.current && box.current) {
      box.current.scrollTop = box.current.scrollHeight;
    }
  }, [shown]);

  return (
    <section className="space-y-3" aria-label="Messages of the application">
      <div className="flex flex-wrap items-center gap-2">
        {services.length > 1 ? (
          <select aria-label="Service" value={service} onChange={(event) => setService(event.target.value)} className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {services.map((name) => <option key={name}>{name}</option>)}
          </select>
        ) : null}
        <Input type="search" aria-label="Search" placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} className="h-9 w-56" />
        <Button type="button" size="sm" variant="outline" aria-pressed={live} onClick={() => setLive((value) => !value)}>{live ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{live ? 'Pause' : 'Continue'}</Button>
        <CopyButton label="Copy all messages" value={shown.map((line) => `${line.timestamp} ${line.message}`).join('\n')} />
      </div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div
        ref={box} tabIndex={0} role="log" aria-live="off"
        onScroll={(event) => { const element = event.currentTarget; atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}
        className="h-[26rem] overflow-auto rounded-lg border bg-card p-3 font-mono text-xs leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {lines === null && !error ? <p className="text-muted-foreground">Loading</p> : null}
        {lines !== null && shown.length === 0 ? <p className="text-muted-foreground">{lines.length === 0 ? 'The application has not written any messages.' : 'No message contains this text.'}</p> : null}
        {shown.map((line, index) => (
          <p key={`${line.timestamp}-${index}`} className={cn('whitespace-pre-wrap break-words', /\b(error|exception|fatal)\b/i.test(line.message) && 'text-danger', /\bwarn(ing)?\b/i.test(line.message) && 'text-warning')}>
            <time className="mr-3 select-none text-muted-foreground" dateTime={line.timestamp}>{line.timestamp.slice(11, 19)}</time>{line.message}
          </p>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">Times are in UTC. The newest 30 MB per application are kept.</p>
    </section>
  );
}
