'use client';

import { useEffect, useState } from 'react';
import { Pause, Play } from 'lucide-react';

import { LogLines, type LogLine } from '@/components/log-lines';
import { Button } from '@/components/ui/button';

const POLL_MS = 3_000;
const SELECT = 'h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/** Messages an application writes while it runs, and the last ones of the version before. */
export function RuntimeLogs({ projectId, services }: { projectId: string; services: string[] }) {
  const [service, setService] = useState(services[0]!);
  const [version, setVersion] = useState<'current' | 'previous'>('current');
  const [lines, setLines] = useState<LogLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const following = live && version === 'current';
  const query = `service=${encodeURIComponent(service)}&version=${version}`;

  useEffect(() => {
    setLines(null);
  }, [query]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      if (document.visibilityState === 'visible') {
        const response = await fetch(`/api/projects/${projectId}/runtime-logs?${query}&tail=500`, { cache: 'no-store' }).catch(() => null);
        const payload = await response?.json().catch(() => null) as { lines?: LogLine[]; message?: string } | null;
        if (stopped) return;
        if (response?.ok && payload?.lines) {
          setLines(payload.lines);
          setError(null);
        } else {
          setError(payload?.message ?? 'The messages could not be loaded.');
        }
      }
      if (following && !stopped) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [projectId, query, following]);

  return (
    <section className="space-y-3" aria-label="Messages of the application">
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <LogLines
        label="Messages of the application" lines={error && !lines ? [] : lines} download={`/api/projects/${projectId}/runtime-logs/download?${query}`}
        empty={version === 'previous' ? 'Nothing is stored about an earlier version. From now on, the last messages are kept with each update.' : 'The application has not written any messages.'}
        before={(
          <>
            {services.length > 1 ? <select aria-label="Service" value={service} onChange={(event) => setService(event.target.value)} className={SELECT}>{services.map((name) => <option key={name}>{name}</option>)}</select> : null}
            <select aria-label="Version" value={version} onChange={(event) => setVersion(event.target.value as typeof version)} className={SELECT}><option value="current">Current version</option><option value="previous">Version before</option></select>
          </>
        )}
        after={version === 'current' ? <Button type="button" size="sm" variant="outline" aria-pressed={!live} onClick={() => setLive((value) => !value)}>{live ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{live ? 'Pause' : 'Continue'}</Button> : null}
      />
      <p className="text-xs text-muted-foreground">Times are those of this computer. The newest 30 MB of the running version are kept, and the last 2,000 messages of the three versions before.</p>
    </section>
  );
}
