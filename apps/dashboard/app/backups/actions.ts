'use server';

import { revalidatePath } from 'next/cache';

import type { ActionResult } from '@/app/hosting-actions';
import type { BackupSettings } from '@/lib/backups';
import { HostingApiError, hostingApi } from '@/lib/hosting-api';

async function run<T>(method: string, path: string, body?: unknown): Promise<ActionResult<T>> {
  try {
    const data = await hostingApi<T>(method, path, body, 30_000);
    revalidatePath('/backups', 'layout');
    return { ok: true, data };
  } catch (error) {
    return error instanceof HostingApiError ? { ok: false, code: error.code, message: error.message } : { ok: false, code: 'UNEXPECTED', message: 'Something unexpected happened. Try again.' };
  }
}

export async function createBackup(projectIds: string[] | null) {
  return run<{ id: string }>('POST', '/backups', { projectIds });
}

export async function saveBackupSettings(settings: Pick<BackupSettings, 'automatic' | 'frequency' | 'weekday' | 'time' | 'timeZone' | 'keep' | 'projectIds'>) {
  return run('PUT', '/backups/settings', settings);
}

export async function setRecoveryPassword(password: string) {
  return run('PUT', '/backups/recovery-password', { password });
}

export async function chooseBackupFolder() {
  return run('POST', '/backups/folder');
}

export async function forgetBackupFolder() {
  return run('DELETE', '/backups/folder');
}

export async function importBackup() {
  return run<{ id: string }>('POST', '/backups/import');
}

export async function unlockBackup(id: string, password: string) {
  return run('POST', `/backups/${id}/unlock`, { password });
}

export async function checkBackup(id: string) {
  return run('POST', `/backups/${id}/check`);
}

export async function copyBackup(id: string) {
  return run('POST', `/backups/${id}/copy`);
}

export async function deleteBackup(id: string) {
  return run('DELETE', `/backups/${id}`);
}

export async function restoreProject(id: string, projectId: string, name: string) {
  return run<{ projectId: string }>('POST', `/backups/${id}/restore`, { projectId, name });
}
