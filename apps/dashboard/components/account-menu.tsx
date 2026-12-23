import { LogOut } from 'lucide-react';

import { signOutDashboardSessionAction as signOutAction } from '@/app/sign-in/actions';
import { Button } from '@/components/ui/button';
import { resolveViewerContext } from '@/lib/api';

export async function AccountMenu() {
  const { viewer } = await resolveViewerContext().catch(() => ({ viewer: null }));
  if (!viewer) {
    return null;
  }

  return (
    <div className="flex items-center justify-between gap-2 rounded-md px-3 py-1.5">
      <span className="min-w-0 truncate text-sm text-muted-foreground" title={viewer.user?.email}>{viewer.user?.name ?? 'Signed in'}</span>
      <form action={signOutAction}>
        <Button type="submit" variant="ghost" size="icon" aria-label="Sign out" title="Sign out"><LogOut className="h-4 w-4" /></Button>
      </form>
    </div>
  );
}
