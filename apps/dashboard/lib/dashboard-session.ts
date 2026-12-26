import { cookies } from 'next/headers';

const SESSION_COOKIE_NAME = 'vcloudrunner_dashboard_session';

export async function getDashboardSessionToken(): Promise<string | null> {
  return (await cookies()).get(SESSION_COOKIE_NAME)?.value ?? null;
}

export async function setDashboardSessionToken(token: string) {
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production'
  });
}

export async function clearDashboardSessionToken() {
  (await cookies()).delete(SESSION_COOKIE_NAME);
}
