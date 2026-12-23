import 'server-only';

import { redirect } from 'next/navigation';

import { HostingApiError, fetchOverview } from './hosting-api';
import type { PlatformOverview } from './hosting';

export type OverviewResult = { overview: PlatformOverview; error: null } | { overview: null; error: string };

/** Loads the overview, and sends people whose session has ended to the sign-in page. */
export async function loadOverview(path: string, projectId?: string): Promise<OverviewResult> {
  try {
    return { overview: await fetchOverview(projectId), error: null };
  } catch (error) {
    if (error instanceof HostingApiError && error.status === 401) {
      redirect(`/sign-in?reason=sign-in-required&redirectTo=${encodeURIComponent(path)}`);
    }
    return { overview: null, error: error instanceof Error ? error.message : 'Vcloudrunner does not answer.' };
  }
}
