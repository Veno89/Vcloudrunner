'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';

import { Notice } from '@/components/notice';
import { Button } from '@/components/ui/button';

interface FillState {
  step: 'backup' | 'filling' | 'done' | 'failed';
  message: string | null;
}

const POLL_MS = 1_500;
const STEPS = { sending: 'Reading the file', backup: 'Making a backup first', filling: 'Filling the database' };

/** Replaces a database by the contents of a file. Follows the work until it is finished. */
export function FillDatabase({ projectId, databaseId, name, onClose }: { projectId: string; databaseId: string; name: string; onClose: () => void }) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [state, setState] = useState<FillState | { step: 'sending'; message: null } | null>(null);
  const address = `/api/projects/${projectId}/databases/${databaseId}`;
  const working = state !== null && state.step !== 'done' && state.step !== 'failed';
  const step = state?.step;

  useEffect(() => {
    if (step !== 'backup' && step !== 'filling') return;
    const timer = setInterval(() => {
      void fetch(`${address}/fill`, { cache: 'no-store' }).then((answer) => (answer.ok ? answer.json() as Promise<{ data: FillState | null }> : null)).then((body) => {
        if (!body) return; // Not reachable for a moment.
        setState(body.data ?? { step: 'failed', message: 'Vcloudrunner was restarted in between. Look at the database before you try again.' });
        if (body.data?.step === 'done') router.refresh();
      }).catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [address, step, router]);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    setState({ step: 'sending', message: null });
    const answer = await fetch(`${address}/content`, { method: 'PUT', body: file }).catch(() => null);
    const body = await answer?.json().catch(() => null) as { data?: FillState; message?: string } | null;
    setState(answer?.ok && body?.data ? body.data : { step: 'failed', message: body?.message ?? 'The file could not be sent.' });
  };

  if (state?.step === 'done') {
    return <Notice title="The database has the contents of the file" actions={<Button type="button" size="sm" variant="ghost" onClick={onClose}>Close</Button>}>The application was started again. What was in the database before is in the newest backup.</Notice>;
  }

  return (
    <form onSubmit={(event) => void start(event)} className="space-y-3 rounded-md border border-warning/40 px-3 py-3">
      <div>
        <label htmlFor={`file-${databaseId}`} className="field-label">Everything in {name} is replaced by the contents of this file. A backup is made first.</label>
        <input id={`file-${databaseId}`} type="file" required accept=".sql,.gz,.dump,.backup" disabled={working} className="block text-sm file:mr-3 file:rounded-md file:border file:border-input file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:text-foreground" onChange={(event) => { setFile(event.target.files?.[0] ?? null); setState(null); }} />
        <p className="field-hint">A copy from &quot;Download a copy&quot;, or from pg_dump, DBeaver or pgAdmin: SQL, SQL with gzip, or a dump file.</p>
      </div>
      {state?.step === 'failed' ? <p role="alert" className="text-sm text-danger">{state.message}</p> : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={working || !file}>{working ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{working ? STEPS[state.step as keyof typeof STEPS] : 'Replace contents'}</Button>
        {!working ? <Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button> : null}
      </div>
    </form>
  );
}
