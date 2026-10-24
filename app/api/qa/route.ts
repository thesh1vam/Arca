/**
 * Architecture-Aware Q&A API Endpoint (Phase 9)
 *
 * Route: POST /api/qa
 * Contract: QaRequest -> ApiResponse<QaResponse>
 *
 * Provides architecture-aware, grounded conversational inquiry over synthesized
 * system architectures, optionally scoped to a selected component and supported
 * by semantic knowledge retrieval.
 */

import { handleQaRequest } from './handler.ts'

export async function POST(request: Request): Promise<Response> {
  return handleQaRequest(request)
}
