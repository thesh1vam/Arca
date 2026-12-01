/**
 * Arca Health & Liveness Request Handler (Phase 11.2 / Stage 4 PR 2)
 *
 * Reports:
 * - Application liveness (HTTP 200)
 * - Structural configuration & callable binding availability (D1, Vectorize, Workers AI)
 * - Timestamp and request correlation ID
 *
 * Side-effect free: Does not perform expensive remote inference or writes,
 * and never exposes sensitive Cloudflare account IDs, tokens, or database IDs.
 */

import {
  isValidD1Database,
  isValidVectorizeIndex,
  isValidWorkersAi,
  PLACEHOLDER_D1_DATABASE_ID,
  resolveCloudflareEnv,
  type CloudflareEnv,
} from '../../../generation/env.ts'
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

function hasValidRestCredentials(env: CloudflareEnv): boolean {
  return Boolean(
    env.CLOUDFLARE_ACCOUNT_ID &&
      env.CLOUDFLARE_ACCOUNT_ID.trim().length > 0 &&
      env.CLOUDFLARE_API_TOKEN &&
      env.CLOUDFLARE_API_TOKEN.trim().length > 0
  )
}

export async function handleHealthGet(
  request?: Request,
  envOverride?: CloudflareEnv
): Promise<Response> {
  const req = request ?? new Request('http://localhost/api/health')
  const requestId = resolveRequestId(req)

  let d1Available = false
  let vectorizeAvailable = false
  let aiAvailable = false

  try {
    const env = await resolveCloudflareEnv(envOverride)
    const restConfigured = hasValidRestCredentials(env)

    d1Available = Boolean(
      isValidD1Database(env.DB) ||
        (restConfigured &&
          env.CLOUDFLARE_D1_DATABASE_ID &&
          env.CLOUDFLARE_D1_DATABASE_ID.trim().length > 0 &&
          env.CLOUDFLARE_D1_DATABASE_ID !== PLACEHOLDER_D1_DATABASE_ID)
    )

    vectorizeAvailable = Boolean(
      isValidVectorizeIndex(env.VECTORIZE ?? env.VECTOR_INDEX) || restConfigured
    )

    aiAvailable = Boolean(isValidWorkersAi(env.AI) || restConfigured)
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
