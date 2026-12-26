'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';

import { CopyButton } from '@/components/copy-button';
import { LocalTime } from '@/components/local-time';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { findProblem } from '@/lib/log-problems';
import { cn } from '@/lib/utils';

export interface LogLine {
  timestamp: string;
  message: string;
  level?: string;
}

interface LogLinesProps {
  label: string;
  /** Null while they are loaded for the first time. */
  lines: LogLine[] | null;
  empty: string;
  /** Address of a file with everything that is stored. */
  download?: string;
  /** Shown before the search field. */
  before?: ReactNode;
  after?: ReactNode;
}

/** Messages with search, problems only, copy and download. Follows the newest line until somebody scrolls up. */
export function LogLines({ label, lines, empty, download, before, after }: LogLinesProps) {
  const [search, setSearch] = useState('');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (lines ?? []).map((line) => ({ ...line, problem: findProblem(line) }))
      .filter((line) => (term === '' || line.message.toLowerCase().includes(term)) && (!problemsOnly || line.problem !== null));
  }, [lines, search, problemsOnly]);

  useEffect(() => {
    if (atEnd.current && box.current) {
      box.current.scrollTop = box.current.scrollHeight;
    }
  }, [shown]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {before}
        <Input type="search" aria-label="Search" placeholder="Search" value={search} onChange={(event) => setSearch(event.target.value)} className="h-9 w-56" />
        <label className="flex h-9 cursor-pointer items-center gap-2 px-1 text-sm"><input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} />Problems only</label>
        {after}
        <CopyButton label="Copy the messages shown" value={shown.map((line) => `${line.timestamp} ${line.message}`).join('\n')} />
        {download ? <Button asChild size="icon" variant="ghost"><a href={download} download aria-label="Download all messages" title="Download all messages"><Download className="h-4 w-4" /></a></Button> : null}
      </div>
      <div
        ref={box} tabIndex={0} role="log" aria-live="off" aria-label={label}
        onScroll={(event) => { const element = event.currentTarget; atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40; }}
        className="h-[26rem] overflow-auto rounded-lg border bg-card p-3 font-mono text-xs leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {lines === null ? <p className="text-muted-foreground">Loading</p> : shown.length === 0 ? <p className="text-muted-foreground">{lines.length === 0 ? empty : problemsOnly && search.trim() === '' ? 'No message looks like a problem.' : 'No message fits.'}</p> : null}
        {shown.map((line, index) => (
          <p key={`${line.timestamp}-${index}`} className={cn('whitespace-pre-wrap break-words', line.problem === 'error' && 'text-danger', line.problem === 'warning' && 'text-warning')}>
            <LocalTime value={line.timestamp} show="time" className="mr-3 select-none text-muted-foreground" />{line.message}
          </p>
        ))}
      </div>
    </div>
  );
}
