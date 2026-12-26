'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { setDashboardSessionToken } from '@/lib/dashboard-session';
import { hostingApi } from '@/lib/hosting-api';

export async function registerAction(formData: FormData) {
  const read = (name: string) => { const value = formData.get(name); return typeof value === 'string' ? value : ''; };
  const backWithError = (message: string): never => redirect(`/register?${new URLSearchParams({ status: 'error', message })}`);

  if (read('password') !== read('confirmPassword')) {
    backWithError('The two passwords are different.');
  }

  const session = await hostingApi<{ token: string }>('POST', '/auth/register', { name: read('name').trim(), email: read('email').trim(), password: read('password') })
    .catch((error: unknown) => error as Error);
  if (session instanceof Error) {
    return backWithError(session.message);
  }

  await setDashboardSessionToken(session.token);
  revalidatePath('/', 'layout');
  redirect('/');
}
