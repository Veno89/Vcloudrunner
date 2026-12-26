import { NextResponse, type NextRequest } from 'next/server';

const PUBLIC_PATHS = [
  '/sign-in',
  '/register'
];

const SESSION_COOKIE_NAME = 'vcloudrunner_dashboard_session';

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (sessionToken) {
    return NextResponse.next();
  }

  const signInUrl = new URL('/sign-in', request.url);
  signInUrl.searchParams.set('reason', 'sign-in-required');
  if (pathname !== '/') {
    signInUrl.searchParams.set('redirectTo', pathname);
  }

  return NextResponse.redirect(signInUrl);
}

export const config = {
  // The API routes check the session themselves. Next.js would also cut off large files that pass through here.
  matcher: [
    '/((?!api/|_next/static|_next/image|favicon.ico|.*\\.).*)'
  ]
};
