/**
 * Arca Knowledge Base Cleanup Cron Route (Phase 4.2.6.7)
 *
 * Route: POST /api/cron/cleanup
 * Route: GET /api/cron/cleanup (strictly diagnostic, read-only)
 */

import {
  handleCleanupGet,
  handleCleanupPost,
  type CleanupCronDiagnosticResponse,
  type CleanupCronResponse,
} from './handler.ts'

export type { CleanupCronDiagnosticResponse, CleanupCronResponse }

/**
 * GET /api/cron/cleanup
 * Strictly read-only and diagnostic. Never mutates D1 or Vectorize.
 */
export async function GET(request: Request): Promise<Response> {
  return handleCleanupGet(request)
}

/**
 * POST /api/cron/cleanup
 * Authenticated, lease-protected, bounded, and idempotent orphan chunk cleanup.
 */
export async function POST(request: Request): Promise<Response> {
  return handleCleanupPost(request)
}
