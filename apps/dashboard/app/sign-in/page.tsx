import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { FormSubmitButton } from '@/components/form-submit-button';
import { Logo } from '@/components/logo';
import { Notice } from '@/components/notice';
import { Input } from '@/components/ui/input';
import { hostingApi } from '@/lib/hosting-api';
import { signInWithApiTokenAction, signInWithCredentialsAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Sign in' };

interface SignInPageProps {
  searchParams?: Promise<{ status?: string; message?: string; redirectTo?: string; reason?: string }>;
}

export default async function SignInPage(props: SignInPageProps) {
  const searchParams = await props.searchParams;
  const setup = await hostingApi<{ registrationOpen: boolean }>('GET', '/auth/setup').catch(() => null);
  if (setup?.registrationOpen && !searchParams?.redirectTo?.startsWith('/invitations/')) {
    redirect('/register');
  }
  const redirectTo = searchParams?.redirectTo ?? '/';

  return (
    <div className="space-y-6">
      <Logo className="h-9 w-9" />
      <h1 className="text-2xl font-semibold tracking-tight">Sign in to Vcloudrunner</h1>
      {!setup ? <Notice level="error" title="The server does not answer">Start Vcloudrunner from its shortcut, then reload this page.</Notice> : null}
      {searchParams?.status === 'error' && searchParams.message ? <Notice level="error" title={searchParams.message} /> : null}
      <form action={signInWithCredentialsAction} className="space-y-4">
        <input type="hidden" name="redirectTo" value={redirectTo} />
        <div><label htmlFor="email" className="field-label">Email</label><Input id="email" name="email" type="email" autoComplete="username" required autoFocus /></div>
        <div><label htmlFor="password" className="field-label">Password</label><Input id="password" name="password" type="password" autoComplete="current-password" required /></div>
        <FormSubmitButton idleText="Sign in" pendingText="Signing in" className="w-full" />
      </form>
      <details>
        <summary className="rounded-sm text-sm text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Use an API token instead</summary>
        <form action={signInWithApiTokenAction} className="mt-3 flex gap-2">
          <input type="hidden" name="redirectTo" value={redirectTo} />
          <Input name="token" type="password" aria-label="API token" autoComplete="off" required />
          <FormSubmitButton idleText="Sign in" pendingText="Signing in" />
        </form>
      </details>
    </div>
  );
}
