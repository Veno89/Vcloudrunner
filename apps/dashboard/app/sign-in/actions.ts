'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import type { Viewer } from '@/lib/account';
import { normalizeRedirectTarget } from '@/lib/redirect-target';
import { clearDashboardSessionToken, setDashboardSessionToken } from '@/lib/dashboard-session';
import { HostingApiError, hostingApi } from '@/lib/hosting-api';

function readText(formData: FormData, name: string) {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
}

function backWithError(message: string, redirectTo: string): never {
  redirect(`/sign-in?${new URLSearchParams({ redirectTo, status: 'error', message })}`);
}

async function startSession(token: string, redirectTo: string): Promise<never> {
  await setDashboardSessionToken(token);
  revalidatePath('/', 'layout');
  redirect(redirectTo);
}

export async function signInWithCredentialsAction(formData: FormData) {
  const redirectTo = normalizeRedirectTarget(readText(formData, 'redirectTo'));
  const session = await hostingApi<{ token: string }>('POST', '/auth/login', { email: readText(formData, 'email').trim(), password: readText(formData, 'password') })
    .catch((error: unknown) => error as Error);
  if (session instanceof Error) {
    backWithError(session instanceof HostingApiError ? session.code === 'INVALID_CREDENTIALS' ? 'The email address or the password is not correct.' : session.message : 'Signing in did not work. Try again.', redirectTo);
  }
  await startSession(session.token, redirectTo);
}

export async function signInWithApiTokenAction(formData: FormData) {
  const redirectTo = normalizeRedirectTarget(readText(formData, 'redirectTo'));
  const token = readText(formData, 'token').trim();
  const viewer = await hostingApi<Viewer>('GET', '/auth/me', undefined, 10_000, token).catch((error: unknown) => error as Error);
  if (viewer instanceof Error) {
    backWithError(viewer instanceof HostingApiError && viewer.status === 503 ? viewer.message : 'This token is not known, or it does not work any more.', redirectTo);
  }
  await startSession(token, redirectTo);
}

export async function signOutDashboardSessionAction() {
  // Signing out has to work without the server as well. The sign-in then ends by itself after 30 days.
  await hostingApi<unknown>('POST', '/auth/logout').catch(() => undefined);
  await clearDashboardSessionToken();
  revalidatePath('/', 'layout');
  redirect('/sign-in');
}
