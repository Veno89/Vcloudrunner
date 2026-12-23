import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { Logo } from '@/components/logo';
import { Notice } from '@/components/notice';
import { FormSubmitButton } from '@/components/form-submit-button';
import { Input } from '@/components/ui/input';
import { hostingApi } from '@/lib/hosting-api';
import { registerAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Create your account' };

export default async function RegisterPage(
  props: { searchParams?: Promise<{ status?: string; message?: string; redirectTo?: string }> }
) {
  const searchParams = await props.searchParams;
  const setup = await hostingApi<{ registrationOpen: boolean }>('GET', '/auth/setup').catch(() => null);
  // Invited people arrive with a page to return to, and the API decides whether they may join.
  if (setup && !setup.registrationOpen && !searchParams?.redirectTo?.startsWith('/invitations/')) {
    redirect('/sign-in');
  }

  return (
    <div className="space-y-6">
      <Logo className="h-9 w-9" />
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Create your account</h1>
        <p className="text-muted-foreground">You are the owner of this server. After this, nobody else can sign up.</p>
      </div>
      {searchParams?.status === 'error' && searchParams.message ? <Notice level="error" title={searchParams.message} /> : null}
      <form action={registerAction} className="space-y-4">
        <input type="hidden" name="redirectTo" value={searchParams?.redirectTo ?? '/'} />
        <div><label htmlFor="name" className="field-label">Name</label><Input id="name" name="name" autoComplete="name" required autoFocus /></div>
        <div><label htmlFor="email" className="field-label">Email</label><Input id="email" name="email" type="email" autoComplete="email" required /><p className="field-hint">Only used to sign in. Nothing is sent to it.</p></div>
        <div><label htmlFor="password" className="field-label">Password</label><Input id="password" name="password" type="password" autoComplete="new-password" minLength={8} required /><p className="field-hint">At least 8 characters. There is no way to reset it by email, so store it safely.</p></div>
        <div><label htmlFor="confirmPassword" className="field-label">Repeat password</label><Input id="confirmPassword" name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></div>
        <FormSubmitButton idleText="Create account" pendingText="Creating account" className="w-full" />
      </form>
    </div>
  );
}
