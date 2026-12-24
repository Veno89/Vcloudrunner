import type { Metadata } from 'next';

import { AssistantChat } from '@/components/assistant-chat';
import { Notice } from '@/components/notice';
import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';
import type { AssistantConversation } from '@/lib/assistant';
import { HostingApiError, hostingApi } from '@/lib/hosting-api';
import { loadOverview } from '@/lib/page-data';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Assistant' };

export default async function AssistantPage(props: { searchParams: Promise<{ project?: string; about?: string }> }) {
  const { project, about } = await props.searchParams;
  const { overview } = await loadOverview('/assistant');
  const { conversation, error } = await hostingApi<AssistantConversation>('GET', '/assistant').then(
    (data) => ({ conversation: data, error: null }),
    (reason: unknown) => ({ conversation: null, error: reason })
  );

  if (!conversation) {
    const notOwner = error instanceof HostingApiError && error.code === 'PLATFORM_OWNER_REQUIRED';
    return (
      <PageLayout className="max-w-3xl">
        <PageHeader title="Assistant" />
        {notOwner
          ? <Notice title="Only for the owner of this installation">The assistant uses the personal Claude plan of the person who set up Vcloudrunner.</Notice>
          : <Notice level="error" title="The assistant could not be loaded">{error instanceof Error ? error.message : null}</Notice>}
      </PageLayout>
    );
  }

  const projects = (overview?.projects ?? []).map(({ id, name, sourceType }) => ({ id, name, hasFolder: sourceType === 'folder' }));
  const chosen = projects.some((item) => item.id === project) ? project! : '';
  return (
    <PageLayout className="max-w-3xl">
      <AssistantChat
        key={`${chosen}/${about ?? ''}`} initial={conversation} projects={projects} initialProject={chosen}
        initialQuestion={about === 'failure' ? 'Why did the last deployment fail? Please fix it.' : ''}
      />
    </PageLayout>
  );
}
