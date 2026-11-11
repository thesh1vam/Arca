/**
 * Arca Authentication Route Handler (Phase 11.7)
 *
 * Route: /api/auth/[...all]
 *
 * Handles Google OAuth callbacks, sign-in redirects, session retrieval,
 * and sign-out requests via Better Auth.
 */

import { getAuth } from '../../../../auth/index.ts'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const auth = await getAuth()
  return auth.handler(request)
}

export async function POST(request: Request): Promise<Response> {
  const auth = await getAuth()
  return auth.handler(request)
}
