'use client';

import { useState, useTransition } from 'react';
import { CircleAlert, CircleCheck, Globe2, Loader2, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { DomainCheckResult } from '@vcloudrunner/shared-types';

import { addDomain, checkDomainAction, removeDomain } from '@/app/hosting-actions';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';

const RESULTS: Record<DomainCheckResult, string> = {
  works: 'Works. Visitors reach your application, with a secure connection.',
  'no-address': 'The domain does not lead anywhere yet. Add it to your tunnel at Cloudflare (step 3). New entries can take a few minutes.',
  'tunnel-down': 'Cloudflare knows the domain, but has no connection to this computer. Check that the tunnel is on and that the service at Cloudflare is http://caddy:8081.',
  elsewhere: 'The domain leads to something else. Check that this project is set to "Internet", and that the domain is entered in your tunnel at Cloudflare.',
  'no-certificate': 'The domain answers, but without a valid certificate. Wait a few minutes after adding it at Cloudflare.',
  'no-answer': 'The domain exists, but nothing answers. Check that it is entered in your tunnel at Cloudflare.'
};

export function DomainManager({ projectId, domains }: { projectId: string; domains: Array<{ id: string; host: string }> }) {
  const [host, setHost] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <div className="space-y-3">
      {domains.length > 0 ? <ul className="divide-y rounded-lg border bg-card">{domains.map((domain) => <DomainRow key={domain.id} projectId={projectId} domain={domain} />)}</ul> : null}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          startTransition(async () => {
            const result = await addDomain(projectId, host.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''));
            if (result.ok) setHost('');
            else setError(result.message);
          });
        }}
      >
        <div className="w-72 max-w-full"><TextField label="Add a domain" value={host} onChange={setHost} placeholder="www.example.com" required /></div>
        <Button type="submit" variant="outline" disabled={pending || host.trim() === ''}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Add</Button>
        {error ? <p role="alert" className="w-full text-sm text-danger">{error}</p> : null}
      </form>
    </div>
  );
}

function DomainRow({ projectId, domain }: { projectId: string; domain: { id: string; host: string } }) {
  const [result, setResult] = useState<DomainCheckResult | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();
  const Icon = result === null ? Globe2 : result === 'works' ? CircleCheck : CircleAlert;

  const check = () => startTransition(async () => {
    const answer = await checkDomainAction(projectId, domain.id);
    if (answer.ok) setResult(answer.data.result);
    else toast.error(answer.message);
  });
  const remove = () => startTransition(async () => {
    const answer = await removeDomain(projectId, domain.id);
    if (!answer.ok) toast.error(answer.message);
  });

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Icon className={`h-4 w-4 shrink-0 ${result === null ? 'text-muted-foreground' : result === 'works' ? 'text-success' : 'text-warning'}`} aria-hidden="true" />
        <a href={`https://${domain.host}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 break-all font-medium hover:underline">{domain.host}</a>
        {confirming ? (
          <><Button type="button" variant="destructive" size="sm" disabled={pending} onClick={remove}>Remove</Button><Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(false)}>Keep</Button></>
        ) : (
          <><Button type="button" variant="outline" size="sm" disabled={pending} onClick={check}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Check</Button>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${domain.host}`} onClick={() => setConfirming(true)}><Trash2 className="h-4 w-4" /></Button></>
        )}
      </div>
      {result ? <p role="status" className="mt-1.5 pl-6 text-sm text-muted-foreground">{RESULTS[result]}</p> : null}
    </li>
  );
}
