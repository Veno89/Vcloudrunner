'use client';

import { useState, useTransition } from 'react';
import { Loader2, Plus } from 'lucide-react';
import { toast } from 'sonner';

import { createToken, endToken, replaceToken } from '@/app/account-actions';
import { CopyButton } from '@/components/copy-button';
import { Notice } from '@/components/notice';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { TOKEN_RIGHTS, type ApiToken } from '@/lib/api-tokens';
import type { ActionResult } from '@/lib/action-result';
import { formatAgo } from '@/lib/format';

type ListedToken = ApiToken & { isSignIn: boolean };

export function TokenManager({ tokens }: { tokens: ListedToken[] }) {
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const own = tokens.filter((token) => !token.isSignIn);
  const signIns = tokens.filter((token) => token.isSignIn);

  return (
    <div className="space-y-6">
      {created ? (
        <Notice title="Copy this token now. It is not shown again." actions={<Button type="button" size="sm" variant="ghost" onClick={() => setCreated(null)}>I have copied it</Button>}>
          <p className="flex items-center gap-1"><code className="break-all text-xs text-foreground">{created}</code><CopyButton label="Copy token" value={created} /></p>
        </Notice>
      ) : null}

      {creating
        ? <CreateForm onClose={() => setCreating(false)} onCreated={setCreated} />
        : <Button type="button" onClick={() => setCreating(true)}><Plus className="h-4 w-4" />Create token</Button>}

      <section aria-labelledby="own" className="space-y-2.5">
        <h2 id="own" className="text-base font-semibold">Your tokens</h2>
        {own.length > 0
          ? <ul className="divide-y rounded-lg border bg-card">{own.map((token) => <TokenRow key={token.id} token={token} onReplaced={setCreated} />)}</ul>
          : <p className="text-sm text-muted-foreground">There are none. The dashboard works without them.</p>}
      </section>

      {signIns.length > 0 ? (
        <details>
          <summary className="rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Sign-ins of the dashboard ({signIns.length})</summary>
          <ul className="mt-3 divide-y rounded-lg border bg-card">{signIns.map((token) => <TokenRow key={token.id} token={token} onReplaced={setCreated} />)}</ul>
        </details>
      ) : null}
    </div>
  );
}

function CreateForm({ onClose, onCreated }: { onClose: () => void; onCreated: (token: string) => void }) {
  const [label, setLabel] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="space-y-5 rounded-lg border bg-card px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          // The whole last day counts, in the time of this computer.
          const expiresAt = expiresOn ? new Date(`${expiresOn}T23:59:59`).toISOString() : null;
          const result = await createToken({ label: label.trim(), role: 'user', scopes, expiresAt });
          if (result.ok) {
            onCreated(result.data);
            onClose();
          } else {
            setError(result.message);
          }
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label htmlFor="token-label" className="field-label">What is it for?</label><Input id="token-label" value={label} placeholder="Backup script" maxLength={128} required onChange={(event) => setLabel(event.target.value)} /></div>
        <div><label htmlFor="token-expires" className="field-label">Works until</label><Input id="token-expires" type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} /><p className="field-hint">Leave empty for a token that never ends by itself.</p></div>
      </div>
      <details>
        <summary className="rounded-sm text-sm text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{scopes.length > 0 ? `Advanced: ${scopes.length} ${scopes.length === 1 ? 'right' : 'rights'} chosen` : 'Advanced: limit what it may do'}</summary>
        <p className="mt-3 text-sm text-muted-foreground">Without a choice, it may do everything you can.</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {TOKEN_RIGHTS.map(([title, rights]) => (
            <fieldset key={title} className="space-y-1.5">
              <legend className="field-label">{title}</legend>
              {rights.map(([scope, text]) => (
                <label key={scope} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="h-4 w-4 accent-[hsl(var(--primary))]" checked={scopes.includes(scope)} onChange={(event) => setScopes((current) => (event.target.checked ? [...current, scope] : current.filter((item) => item !== scope)))} />{text}
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      </details>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <div className="flex gap-2"><Button type="submit" size="sm" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Create</Button><Button type="button" size="sm" variant="ghost" onClick={onClose}>Cancel</Button></div>
    </form>
  );
}

const QUESTIONS = {
  replace: { text: 'Replace it? The current token stops working at once.', button: 'Replace token' },
  end: { text: 'End it? Programs that use it lose their access at once.', button: 'End token' }
} as const;

function TokenRow({ token, onReplaced }: { token: ListedToken; onReplaced: (token: string) => void }) {
  const [question, setQuestion] = useState<keyof typeof QUESTIONS | null>(null);
  const [pending, startTransition] = useTransition();

  const perform = () => startTransition(async () => {
    if (question === 'replace') {
      const result = await replaceToken(token.id);
      if (result.ok) onReplaced(result.data); else toast.error(result.message);
    } else {
      const result: ActionResult<unknown> = await endToken(token.id);
      if (result.ok) toast.success('The token was ended'); else toast.error(result.message);
    }
    setQuestion(null);
  });

  return (
    <li className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{token.isSignIn ? 'Sign-in' : token.label ?? 'Without a name'}{token.role === 'admin' ? ' (administrator)' : ''}</p>
        <p className="text-sm text-muted-foreground"><span className="font-mono text-xs">{token.tokenPreview}</span>, created {formatAgo(token.createdAt)}{token.expiresAt ? `, works until ${token.expiresAt.slice(0, 10)}` : ''}{!token.isSignIn && token.scopes.length > 0 && token.scopes.length < TOKEN_RIGHTS.flatMap(([, rights]) => rights).length && !token.scopes.includes('*') ? ', limited rights' : ''}</p>
      </div>
      {question ? (
        <span className="flex flex-wrap items-center gap-2 text-sm">{QUESTIONS[question].text}
          <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={perform}>{QUESTIONS[question].button}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setQuestion(null)}>Keep</Button>
        </span>
      ) : (
        <span className="flex gap-1">
          {token.isSignIn ? null : <Button type="button" size="sm" variant="ghost" onClick={() => setQuestion('replace')}>Replace</Button>}
          <Button type="button" size="sm" variant="ghost" onClick={() => setQuestion('end')}>End</Button>
        </span>
      )}
    </li>
  );
}
