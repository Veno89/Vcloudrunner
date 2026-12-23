import 'server-only';

import { hostingApi } from './hosting-api';

export interface StoredLogLine {
  id: string;
  level: string;
  message: string;
  timestamp: string;
}

/** The newest lines of a deployment, oldest first. */
export function fetchLatestDeploymentLogs(projectId: string, deploymentId: string, limit: number) {
  return hostingApi<StoredLogLine[]>('GET', `/projects/${projectId}/deployments/${deploymentId}/logs?limit=${limit}&latest=true`);
}
