import type { Metadata } from 'next';

import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import { TokenManager } from '@/components/token-manager';
import { loadViewer } from '@/lib/account';
import { listActiveTokens, type ApiToken } from '@/lib/api-tokens';
import { hostingApi } from '@/lib/hosting-api';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'API tokens' };

export default async function TokensPage() {
  const viewer = await loadViewer();
  const tokens = viewer ? await hostingApi<ApiToken[]>('GET', `/users/${viewer.userId}/api-tokens`).catch(() => null) : null;

  return (
    <PageLayout className="max-w-3xl space-y-7">
      <PageHeader title="API tokens" description="Access for scripts and other programs on this computer. Everyone who has a token can use it, so treat it like a password." />
      {tokens ? <TokenManager tokens={listActiveTokens(tokens)} /> : <Notice level="error" title="The tokens could not be loaded">Reload the page in a moment.</Notice>}
    </PageLayout>
  );
}
