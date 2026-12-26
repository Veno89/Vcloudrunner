import 'server-only';

import { notFound, redirect } from 'next/navigation';

import { HostingApiError, fetchOverview, hostingApi } from './hosting-api';
import type { DeploymentRecord, HostedProject } from './hosting';
import { fetchLatestDeploymentLogs, type StoredLogLine } from './logs-data';

export interface DeploymentView {
  deployment: DeploymentRecord;
  project: HostedProject;
  logs: StoredLogLine[];
}

/** One deployment with its project and output, or why it could not be loaded. Only a missing one is "not found". */
export async function loadDeployment(id: string): Promise<{ view: DeploymentView; error: null } | { view: null; error: string }> {
  if (!/^[0-9a-f-]{36}$/.test(id)) {
    notFound();
  }
  try {
    const deployment = await hostingApi<DeploymentRecord & { projectId: string }>('GET', `/deployments/${id}`);
    const [overview, logs] = await Promise.all([
      fetchOverview(deployment.projectId),
      fetchLatestDeploymentLogs(deployment.projectId, id, 300).catch(() => [])
    ]);
    const project = overview.projects[0];
    if (project) {
      return { view: { deployment, project, logs }, error: null };
    }
  } catch (error) {
    if (!(error instanceof HostingApiError)) {
      throw error;
    }
    if (error.status === 401) {
      redirect(`/sign-in?reason=sign-in-required&redirectTo=${encodeURIComponent(`/deployments/${id}`)}`);
    }
    if (error.status !== 404 && error.status !== 403) {
      return { view: null, error: error.message };
    }
  }
  notFound();
}
