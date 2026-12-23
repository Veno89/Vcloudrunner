'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { registerWithCredentials } from '@/lib/api';
import {
  buildDashboardRegisterHref,
  normalizeDashboardRedirectTarget
} from '@/lib/dashboard-auth-navigation';
import { setDashboardSessionToken } from '@/lib/dashboard-session';

function redirectWithMessage(
  status: 'success' | 'error',
  message: string,
  options?: {
    redirectTo?: string;
  }
) {
  const href = buildDashboardRegisterHref({
    redirectTo: options?.redirectTo
  });
  const joiner = href.includes('?') ? '&' : '?';
  redirect(`${href}${joiner}status=${status}&message=${encodeURIComponent(message)}`);
}

export async function registerAction(formData: FormData) {
  const name = typeof formData.get('name') === 'string' ? String(formData.get('name')).trim() : '';
  const email = typeof formData.get('email') === 'string' ? String(formData.get('email')).trim() : '';
  const password = typeof formData.get('password') === 'string' ? String(formData.get('password')) : '';
  const confirmPassword = typeof formData.get('confirmPassword') === 'string' ? String(formData.get('confirmPassword')) : '';
  const redirectTo = normalizeDashboardRedirectTarget(
    typeof formData.get('redirectTo') === 'string' ? String(formData.get('redirectTo')) : null
  );

  if (!name || !email || !password) {
    redirectWithMessage('error', 'Fill in all fields.', { redirectTo });
    return;
  }

  if (password.length < 8) {
    redirectWithMessage('error', 'Use a password with at least 8 characters.', { redirectTo });
    return;
  }

  if (password !== confirmPassword) {
    redirectWithMessage('error', 'The two passwords are different.', { redirectTo });
    return;
  }

  try {
    const result = await registerWithCredentials({ name, email, password });

    await setDashboardSessionToken(result.token);
    revalidatePath('/', 'layout');

    redirect(redirectTo);
  } catch (error) {
    if (error && typeof error === 'object' && 'digest' in error) {
      throw error;
    }
    const statusMatch = error instanceof Error ? error.message.match(/API_REQUEST_FAILED\s+(\d+)/) : null;
    const statusCode = statusMatch ? Number(statusMatch[1]) : null;

    if (statusCode === 409) {
      redirectWithMessage('error', 'An account with this email already exists. Try signing in instead.', {
        redirectTo
      });
    } else if (statusCode === 403) {
      redirectWithMessage('error', 'This server already has an owner. Sign in with that account.', { redirectTo });
    } else {
      redirectWithMessage('error', 'The account could not be created. Try again.', { redirectTo });
    }
  }
}
