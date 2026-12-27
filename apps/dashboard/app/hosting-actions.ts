'use server';

import type { ProjectAnalysis } from '@vcloudrunner/project-analyzer';
import type { DomainCheckResult, ProjectServiceDefinition, ProjectVisibility } from '@vcloudrunner/shared-types';

import type { AssistantConversation } from '@/lib/assistant';
import { runAction as run, type ActionResult } from '@/lib/action-result';
import { hostingApi } from '@/lib/hosting-api';
import type { ScheduledRequestInput } from '@/lib/schedules';
import type { FolderImport, LaunchRequest } from '@/lib/hosting';
import type { NotificationChange, NotificationSettings } from '@/lib/notifications';

const CONTROL_TIMEOUT_MS = 185_000;

export async function controlProject(projectId: string, action: 'start' | 'stop' | 'restart', serviceName?: string) {
  return run(() => hostingApi<{ services: string[] }>('POST', `/projects/${projectId}/control`, { action, ...(serviceName ? { serviceName } : {}) }, CONTROL_TIMEOUT_MS));
}

export async function cleanUpStorage() {
  return run(() => hostingApi<{ versions: number; networks: number; copies: number }>('POST', '/platform/storage/cleanup', undefined, 60_000));
}

export async function removeLeftoverFiles(volume: string) {
  return run(() => hostingApi<undefined>('DELETE', `/platform/leftover-files/${encodeURIComponent(volume)}`));
}

export async function setAutoDeploy(projectId: string, enabled: boolean) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/auto-deploy`, { enabled }, 45_000));
}

export async function saveSchedule(projectId: string, id: string | null, input: ScheduledRequestInput) {
  return run(() => hostingApi<unknown>(id ? 'PUT' : 'POST', `/projects/${projectId}/schedules${id ? `/${id}` : ''}`, input));
}

export async function removeSchedule(projectId: string, id: string) {
  return run(() => hostingApi<undefined>('DELETE', `/projects/${projectId}/schedules/${id}`));
}

export async function runSchedule(projectId: string, id: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/schedules/${id}/run`, undefined, 310_000));
}

export async function saveNotifications(change: NotificationChange) {
  return run(() => hostingApi<NotificationSettings>('PUT', '/platform/notifications', change));
}

export async function testNotifications() {
  return run(() => hostingApi<{ problems: string[] }>('POST', '/platform/notifications/test', undefined, 45_000));
}

export async function setAccessPassword(projectId: string, password: string | null) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/access-password`, { password }));
}

export async function setDatabaseAccess(open: boolean) {
  return run(() => hostingApi<unknown>('PUT', '/platform/database-access', { open }));
}

/** What a repository contains. Nothing is created yet. */
export async function analyzeRepository(source: { repositoryUrl: string; branch: string; githubInstallationId?: number }) {
  return run(() => hostingApi<ProjectAnalysis>('POST', '/source-analysis', source, 110_000));
}

/** Collects logs of several applications first, which takes longer than other requests. */
export async function askAssistant(input: { question: string; projectId?: string; includeCode?: boolean; timeZone?: string }) {
  return run(() => hostingApi<AssistantConversation>('POST', '/assistant/questions', input, 60_000));
}

export async function runAssistantAction(id: string, value?: string) {
  return run(() => hostingApi<AssistantConversation>('POST', `/assistant/actions/${id}/run`, value === undefined ? {} : { value }, CONTROL_TIMEOUT_MS));
}

export async function dismissAssistantAction(id: string) {
  return run(() => hostingApi<AssistantConversation>('POST', `/assistant/actions/${id}/dismiss`));
}

export async function undoAssistantAction(id: string) {
  return run(() => hostingApi<AssistantConversation>('POST', `/assistant/actions/${id}/undo`));
}

export async function clearAssistant() {
  return run(() => hostingApi<undefined>('DELETE', '/assistant'));
}

/** Builds the project again from its Git branch, image, or the stored copy of its folder. */
export async function deployProject(projectId: string, noCache = false) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/deployments/all`, { noCache }));
}

/** Brings changed settings into effect. Only builds again if they are part of the application. */
export async function applyChanges(projectId: string) {
  return run(() => hostingApi<{ services: unknown[] }>('POST', `/projects/${projectId}/apply`, undefined, 60_000));
}

export async function changeSource(projectId: string, source: { image: string } | { repositoryUrl: string; branch: string }) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/source`, source, 45_000));
}

export interface FolderImportInput {
  projectId?: string;
  chooseFolder?: boolean;
  noCache?: boolean;
  /** Without looking for new commits in the online repository of the folder. */
  folderAsItIs?: boolean;
  /** Builds a new version although the running one has the same files and settings. */
  evenIfUnchanged?: boolean;
}

export async function startFolderImport(input: FolderImportInput = {}) {
  return run(() => hostingApi<FolderImport>('POST', '/folder-imports', input));
}

export async function cancelFolderImport(importId: string) {
  return run(() => hostingApi<undefined>('DELETE', `/folder-imports/${importId}`));
}

export async function launchProject(request: LaunchRequest) {
  return run(async () => {
    const { project } = await hostingApi<{ project: { id: string } }>('POST', '/launch', request, 60_000);
    return { projectId: project.id };
  });
}

export async function rollBackProject(projectId: string, deploymentId: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/deployments/${deploymentId}/rollback`));
}

export async function cancelProjectDeployment(projectId: string, deploymentId: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/deployments/${deploymentId}/cancel`));
}

export async function setProjectVisibility(projectId: string, visibility: ProjectVisibility) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/visibility`, { visibility }));
}

export async function addDomain(projectId: string, host: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/domains`, { host }));
}

export async function removeDomain(projectId: string, domainId: string) {
  return run(() => hostingApi<undefined>('DELETE', `/projects/${projectId}/domains/${domainId}`));
}

export async function checkDomainAction(projectId: string, domainId: string) {
  return run(() => hostingApi<{ result: DomainCheckResult }>('POST', `/projects/${projectId}/domains/${domainId}/check`, undefined, 25_000));
}

export async function saveProjectServices(projectId: string, services: ProjectServiceDefinition[], name?: string) {
  return run(() => hostingApi<unknown>('PATCH', `/projects/${projectId}`, { services, ...(name ? { name } : {}) }));
}

export async function deleteProjectAction(projectId: string, deleteData: boolean) {
  return run(() => hostingApi<undefined>('DELETE', `/projects/${projectId}?deleteData=${deleteData}`, undefined, CONTROL_TIMEOUT_MS));
}

export async function createDatabaseAction(projectId: string, input: { name: string; serviceNames: string[] }) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/databases`, input, 30_000));
}

export async function addRedis(projectId: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/redis`, {}));
}

export async function saveSetting(projectId: string, key: string, value: string) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/environment-variables`, { key, value }));
}

export async function removeSetting(projectId: string, key: string) {
  return run(() => hostingApi<undefined>('DELETE', `/projects/${projectId}/environment-variables/${encodeURIComponent(key)}`));
}

export async function importSettings(projectId: string, content: string) {
  return run(() => hostingApi<{ imported: number; skipped: number }>('POST', `/projects/${projectId}/environment-variables/import`, { content }));
}

/** Values are only sent to the browser when somebody asks to see one. */
export async function revealSetting(projectId: string, key: string): Promise<ActionResult<string>> {
  try {
    const settings = await hostingApi<Array<{ key: string; value: string }>>('GET', `/projects/${projectId}/environment-variables`);
    return { ok: true, data: settings.find((setting) => setting.key === key)?.value ?? '' };
  } catch (error) {
    return { ok: false, code: 'UNAVAILABLE', message: error instanceof Error ? error.message : 'The value could not be loaded.' };
  }
}

interface DatabaseRecord {
  id: string;
  username: string;
  password: string;
  databaseName: string;
  connectionHost: string | null;
  connectionPort: number | null;
  connectionString?: string | null;
}

export async function revealDatabaseAction(projectId: string, databaseId: string): Promise<ActionResult<string>> {
  try {
    const databases = await hostingApi<DatabaseRecord[]>('GET', `/projects/${projectId}/databases`);
    const database = databases.find((item) => item.id === databaseId);
    if (!database?.connectionHost) {
      return { ok: false, code: 'NOT_READY', message: 'The database is not ready yet.' };
    }
    return {
      ok: true,
      data: `postgresql://${database.username}:${encodeURIComponent(database.password)}@${database.connectionHost}:${database.connectionPort}/${database.databaseName}`
    };
  } catch (error) {
    return { ok: false, code: 'UNAVAILABLE', message: error instanceof Error ? error.message : 'The address could not be loaded.' };
  }
}

export async function rotateDatabaseAction(projectId: string, databaseId: string) {
  return run(() => hostingApi<unknown>('POST', `/projects/${projectId}/databases/${databaseId}/rotate-credentials`, undefined, 30_000));
}

export async function linkDatabaseAction(projectId: string, databaseId: string, serviceNames: string[]) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/databases/${databaseId}/service-links`, { serviceNames }));
}

export async function deleteDatabaseAction(projectId: string, databaseId: string) {
  return run(() => hostingApi<undefined>('DELETE', `/projects/${projectId}/databases/${databaseId}`, undefined, 30_000));
}

export async function setDatabaseVerifyTls(projectId: string, databaseId: string, enabled: boolean) {
  return run(() => hostingApi<unknown>('PUT', `/projects/${projectId}/databases/${databaseId}/verify-tls`, { enabled }));
}

export async function setReachesHome(projectId: string, allowed: boolean) {
  return run(() => hostingApi<{ allowed: boolean }>('PUT', `/projects/${projectId}/home-devices`, { allowed }));
}

export async function setLocalHttps(projectId: string, enabled: boolean) {
  return run(() => hostingApi<{ address: string; changedSettings: number }>('PUT', `/projects/${projectId}/local-https`, { enabled }));
}
