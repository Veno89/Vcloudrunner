import { TokenManagementPage } from '@/components/token-management-page';

interface SettingsTokensPageProps {
  searchParams?: Promise<{
    status?: 'success' | 'error';
    message?: string;
  }>;
}

export default async function SettingsTokensPage(props: SettingsTokensPageProps) {
  const searchParams = await props.searchParams;
  return <TokenManagementPage searchParams={searchParams} />;
}
