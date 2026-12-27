'use client';

import { useState, useTransition } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { changePassword, saveProfile } from '@/app/account-actions';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export function ProfileForm({ name: savedName, email: savedEmail }: { name: string; email: string }) {
  const [name, setName] = useState(savedName);
  const [email, setEmail] = useState(savedEmail);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        startTransition(async () => {
          const result = await saveProfile(name.trim(), email.trim());
          if (result.ok) toast.success('Your account was saved');
          else setError(result.message);
        });
      }}
    >
      <div><label htmlFor="name" className="field-label">Name</label><Input id="name" value={name} autoComplete="name" required onChange={(event) => setName(event.target.value)} /></div>
      <div><label htmlFor="email" className="field-label">Email</label><Input id="email" type="email" value={email} autoComplete="email" required onChange={(event) => setEmail(event.target.value)} /></div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save</Button>
    </form>
  );
}

const NO_PASSWORDS = { current: '', next: '', repeated: '' };

export function PasswordForm() {
  const [passwords, setPasswords] = useState(NO_PASSWORDS);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const change = (values: Partial<typeof NO_PASSWORDS>) => setPasswords((current) => ({ ...current, ...values }));

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (passwords.next !== passwords.repeated) {
          setError('The two new passwords are different.');
          return;
        }
        setError(null);
        startTransition(async () => {
          const result = await changePassword(passwords.current, passwords.next);
          if (result.ok) {
            toast.success('Your password was changed. Other browsers have to sign in again.');
            setPasswords(NO_PASSWORDS);
          } else {
            setError(result.message);
          }
        });
      }}
    >
      <div><label htmlFor="currentPassword" className="field-label">Current password</label><Input id="currentPassword" type="password" value={passwords.current} autoComplete="current-password" required onChange={(event) => change({ current: event.target.value })} /></div>
      <div><label htmlFor="newPassword" className="field-label">New password</label><Input id="newPassword" type="password" value={passwords.next} autoComplete="new-password" minLength={8} required onChange={(event) => change({ next: event.target.value })} /><p className="field-hint">At least 8 characters.</p></div>
      <div><label htmlFor="repeatedPassword" className="field-label">Repeat new password</label><Input id="repeatedPassword" type="password" value={passwords.repeated} autoComplete="new-password" minLength={8} required onChange={(event) => change({ repeated: event.target.value })} /></div>
      {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
      <Button type="submit" disabled={pending}>{pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Change password</Button>
    </form>
  );
}
