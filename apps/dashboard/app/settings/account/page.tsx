import type { Metadata } from 'next';

import { ActionToast } from '@/components/action-toast';
import { FormSubmitButton } from '@/components/form-submit-button';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { Input } from '@/components/ui/input';
import { resolveViewerContext } from '@/lib/api';
import { changePasswordAction, saveViewerProfileAction } from './actions';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Account' };

export default async function AccountPage(
  props: { searchParams?: Promise<{ status?: 'success' | 'error'; message?: string }> }
) {
  const searchParams = await props.searchParams;
  const { viewer } = await resolveViewerContext();

  return (
    <PageLayout className="max-w-xl space-y-9">
      <PageHeader title="Account" />
      <ActionToast status={searchParams?.status} message={searchParams?.message} fallbackErrorMessage="The change could not be saved." />
      {!viewer ? <Notice level="error" title="Your account could not be loaded">Sign in again, or reload the page in a moment.</Notice> : (
        <>
          <form action={saveViewerProfileAction} className="space-y-4">
            <div><label htmlFor="name" className="field-label">Name</label><Input id="name" name="name" defaultValue={viewer.user?.name ?? ''} autoComplete="name" required /></div>
            <div><label htmlFor="email" className="field-label">Email</label><Input id="email" name="email" type="email" defaultValue={viewer.user?.email ?? ''} autoComplete="email" required /></div>
            <FormSubmitButton idleText="Save" pendingText="Saving" />
          </form>
          <section aria-labelledby="password" className="space-y-4 border-t pt-7">
            <h2 id="password" className="text-base font-semibold">Password</h2>
            <form action={changePasswordAction} className="space-y-4">
              <div><label htmlFor="currentPassword" className="field-label">Current password</label><Input id="currentPassword" name="currentPassword" type="password" autoComplete="current-password" required /></div>
              <div><label htmlFor="newPassword" className="field-label">New password</label><Input id="newPassword" name="newPassword" type="password" autoComplete="new-password" minLength={8} required /></div>
              <div><label htmlFor="confirmNewPassword" className="field-label">Repeat new password</label><Input id="confirmNewPassword" name="confirmNewPassword" type="password" autoComplete="new-password" minLength={8} required /></div>
              <FormSubmitButton idleText="Change password" pendingText="Changing" />
            </form>
          </section>
        </>
      )}
    </PageLayout>
  );
}
