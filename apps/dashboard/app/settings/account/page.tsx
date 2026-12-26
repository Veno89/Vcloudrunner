import type { Metadata } from 'next';

import { PasswordForm, ProfileForm } from '@/components/account-forms';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { loadViewer } from '@/lib/account';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Account' };

export default async function AccountPage() {
  const viewer = await loadViewer();

  return (
    <PageLayout className="max-w-xl space-y-9">
      <PageHeader title="Account" />
      {viewer?.user ? (
        <>
          <ProfileForm name={viewer.user.name} email={viewer.user.email} />
          <section aria-labelledby="password" className="space-y-4 border-t pt-7">
            <h2 id="password" className="text-base font-semibold">Password</h2>
            <PasswordForm />
          </section>
        </>
      ) : <Notice level="error" title="Your account could not be loaded">Sign in again, or reload the page in a moment.</Notice>}
    </PageLayout>
  );
}
