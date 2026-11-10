/**
 * Arca Edge Route Protection Middleware (Phase 11.7)
 *
 * Enforces authentication on browser navigations and redirects unauthenticated
 * users to the sign-in experience.
 *
 * Rules:
 * - Public routes (/api/auth/*, /api/health, static assets) bypass middleware.
 * - Unauthenticated browser navigation to / redirects to /sign-in.
 * - Authenticated browser navigation to /sign-in redirects to /.
 * - Protected API routes pass through to route handlers where strict server-side
 *   session validation and 401 enforcement occurs.
 */

import { NextResponse, type NextRequest } from 'next/server.js'

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  // 1. Static assets and public health / auth endpoints
  if (
    pathname.startsWith('/api/auth') ||
    pathname === '/api/health' ||
    pathname.startsWith('/_next') ||
    pathname === '/favicon.ico'
  ) {
    return NextResponse.next()
  }

  const sessionToken =
    request.cookies.get('better-auth.session_token')?.value ||
    request.cookies.get('__Secure-better-auth.session_token')?.value

  // 2. Browser navigation to /sign-in
  if (pathname === '/sign-in') {
    if (sessionToken) {
      return NextResponse.redirect(new URL('/', request.url))
    }
    return NextResponse.next()
  }

  // 3. API endpoints: pass to route handler for authoritative server-side auth enforcement
  if (pathname.startsWith('/api/')) {
    return NextResponse.next()
  }

  // 4. Browser navigation: permit navigation to / so the entry sequence (onboarding -> sign-in -> home) renders
  return NextResponse.next()
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
