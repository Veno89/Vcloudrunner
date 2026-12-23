import 'server-only';

import { cache } from 'react';
import { notFound } from 'next/navigation';

import { loadOverview } from './page-data';

/** Loads one project. Repeated calls while rendering one page share a single request. */
export const loadProject = cache(async (projectId: string) => {
  if (!/^[0-9a-f-]{36}$/.test(projectId)) {
    notFound();
  }
  const { overview, error } = await loadOverview(`/projects/${projectId}`, projectId);
  const project = overview?.projects[0] ?? null;
  if (overview && !project) {
    notFound();
  }
  return { overview, project, error };
});
