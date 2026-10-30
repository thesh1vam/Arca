/**
 * Arca Health & Liveness API Endpoint (Phase 11.2)
 *
 * Route: GET /api/health
 *
 * Reports:
 * - Application liveness (HTTP 200)
 * - Configuration & binding availability (D1, Vectorize, Workers AI)
 * - Timestamp and request correlation ID
 *
 * Side-effect free: Does not perform expensive remote inference or writes.
 */

import { PLACEHOLDER_D1_DATABASE_ID, resolveCloudflareEnv } from '../../../generation/env.ts'
import { emitStructuredLog, resolveRequestId } from '../logger.ts'

export interface HealthResponse {
  readonly status: 'ok' | 'degraded'
  readonly service: 'arca'
  readonly timestamp: string
  readonly dependencies: {
    readonly d1: 'available' | 'unconfigured'
    readonly vectorize: 'available' | 'unconfigured'
    readonly ai: 'available' | 'unconfigured'
  }
}

export async function GET(request: Request): Promise<Response>
export async function GET(): Promise<Response>
export async function GET(request?: Request): Promise<Response> {
  const req = request ?? new Request('http://localhost/api/health')
  const requestId = resolveRequestId(req)

  let d1Available = false
  let vectorizeAvailable = false
  let aiAvailable = false

  try {
    const env = await resolveCloudflareEnv()

    d1Available = Boolean(
      env.DB ||
        (env.CLOUDFLARE_ACCOUNT_ID &&
          env.CLOUDFLARE_API_TOKEN &&
          env.CLOUDFLARE_D1_DATABASE_ID &&
          env.CLOUDFLARE_D1_DATABASE_ID !== PLACEHOLDER_D1_DATABASE_ID)
    )

    vectorizeAvailable = Boolean(
      env.VECTORIZE || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    )

    aiAvailable = Boolean(
      env.AI || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN)
    )
  } catch {
    // Non-fatal fallback: dependencies will show as unconfigured
  }

  const isFullyConfigured = d1Available && vectorizeAvailable && aiAvailable
  const status: 'ok' | 'degraded' = isFullyConfigured ? 'ok' : 'degraded'

  const body: HealthResponse = {
    status,
    service: 'arca',
    timestamp: new Date().toISOString(),
    dependencies: {
      d1: d1Available ? 'available' : 'unconfigured',
      vectorize: vectorizeAvailable ? 'available' : 'unconfigured',
      ai: aiAvailable ? 'available' : 'unconfigured',
    },
  }

  // Only emit log if degraded or if explicit non-polled diagnostic inspection is occurring
  if (status === 'degraded') {
    emitStructuredLog({
      timestamp: body.timestamp,
      requestId,
      method: 'GET',
      route: '/api/health',
      outcome: 'client_error',
      statusCode: 200,
      durationMs: 0,
      error: {
        code: 'DEPENDENCY_DEGRADED',
        message: 'One or more required Cloudflare infrastructure bindings are unconfigured.',
        dependency: !d1Available ? 'd1' : !vectorizeAvailable ? 'vectorize' : 'workers-ai',
      },
    })
  }

  return Response.json(body, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    },
  })
}
