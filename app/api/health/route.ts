/**
 * Arca Health & Liveness API Endpoint (Phase 11.2)
 *
 * Route: GET /api/health
 */

import { handleHealthGet, type HealthResponse } from './handler.ts'

export type { HealthResponse }

export async function GET(request: Request): Promise<Response>
export async function GET(): Promise<Response>
export async function GET(request?: Request): Promise<Response> {
  return handleHealthGet(request)
}
