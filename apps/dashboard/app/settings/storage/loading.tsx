import { Loader2 } from 'lucide-react';

import { PageHeader } from '@/components/page-header';
import { PageLayout } from '@/components/page-layout';

export default function Loading() {
  return (
    <PageLayout className="max-w-3xl">
      <PageHeader title="Disk space" />
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Docker is adding up what is used. This can take a minute.</p>
    </PageLayout>
  );
}
