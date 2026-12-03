/**
 * Arca Authentication Route Handler (Phase 11.7)
 *
 * Route: /api/auth/[...all]
 *
 * Handles Google OAuth callbacks, sign-in redirects, session retrieval,
 * and sign-out requests via Better Auth with edge rate limiting.
 */

import { handleAuthRouteRequest } from './handler.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  return handleAuthRouteRequest(request)
}

export async function POST(request: Request): Promise<Response> {
  return handleAuthRouteRequest(request)
}
