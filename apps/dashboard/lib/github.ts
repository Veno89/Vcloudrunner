import 'server-only';

import { hostingApi } from './hosting-api';

export interface GitHubInstallation {
  id: string;
  installationId: number;
  accountLogin: string;
}

export interface GitHubRepository {
  id: number;
  fullName: string;
  private: boolean;
  defaultBranch: string;
  cloneUrl: string;
}

export interface GitHubConnection {
  installations: GitHubInstallation[];
  installUrl: string;
}

/** The connected GitHub accounts, or null when no GitHub App is set up or it cannot be reached. */
export async function loadGitHub(): Promise<GitHubConnection | null> {
  try {
    if (!(await hostingApi<{ configured: boolean }>('GET', '/github/status')).configured) return null;
    const [installations, { url }] = await Promise.all([
      hostingApi<GitHubInstallation[]>('GET', '/github/installations'),
      hostingApi<{ url: string }>('GET', '/github/install-url')
    ]);
    return { installations, installUrl: url };
  } catch {
    return null;
  }
}
