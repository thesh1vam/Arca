/**
 * Component Explanation API Endpoint (Phase 8)
 *
 * Route: POST /api/component/explain
 * Contract: ExplainComponentRequest -> ApiResponse<ExplainComponentResponse>
 *
 * Provides deep, literature-grounded architectural explanations for a target component
 * within a validated architecture.
 */

import { handleExplainRequest } from './handler.ts'

export async function POST(request: Request): Promise<Response> {
  return handleExplainRequest(request)
}
