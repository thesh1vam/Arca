/**
 * Architecture Generation API Endpoint (Phase 6)
 *
 * Route: POST /api/architecture/generate
 * Contract: GenerateArchitectureRequest -> ApiResponse<GenerateArchitectureResponse>
 *
 * Synthesizes grounded system designs using Cloudflare Workers AI and Phase 5 retrieval.
 */

import { handleGenerateRequest } from './handler.ts'

export async function POST(request: Request): Promise<Response> {
  return handleGenerateRequest(request)
}
