'use client';

import { useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { setAccessPassword } from '@/app/hosting-actions';
import { TextField } from '@/components/service-fields';
import { Button } from '@/components/ui/button';

/** One checkbox, and a password when it is switched on. */
export function AccessPassword({ projectId, active }: { projectId: string; active: boolean }) {
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState('');
  const [pending, startTransition] = useTransition();
  const save = (value: string | null) => startTransition(async () => {
    const result = await setAccessPassword(projectId, value);
    if (result.ok) {
      toast.success(value === null ? 'No password is needed any more' : 'Other devices need the password from now on');
      setEditing(false);
      setPassword('');
    } else {
      toast.error(result.message);
    }
  });

  return (
    <section aria-labelledby="password" className="space-y-3">
      <h2 id="password" className="text-sm font-semibold">Password</h2>
      <label className="flex items-start gap-3">
        <input type="checkbox" className="mt-1 h-4 w-4 accent-[hsl(var(--primary))]" checked={active || editing} disabled={pending} onChange={(event) => { if (event.target.checked) setEditing(true); else if (active) save(null); else setEditing(false); }} />
        <span><span className="flex items-center gap-2 font-medium">Ask other devices for a password{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}</span><span className="block text-sm text-muted-foreground">For applications without their own sign-in. Visitors enter it once and stay signed in for 90 days. This computer never needs it.</span></span>
      </label>
      {editing ? (
        <form className="flex flex-wrap items-end gap-2.5 pl-7" onSubmit={(event) => { event.preventDefault(); save(password); }}>
          <div className="w-64"><TextField label="New password" type="password" value={password} onChange={setPassword} required /></div>
          <Button type="submit" disabled={pending || password.length < 6}>Save</Button>
          <Button type="button" variant="ghost" onClick={() => { setEditing(false); setPassword(''); }}>Cancel</Button>
        </form>
      ) : active ? <div className="pl-7"><Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>Change password</Button><p className="field-hint">A new password signs everybody out.</p></div> : null}
    </section>
  );
}
