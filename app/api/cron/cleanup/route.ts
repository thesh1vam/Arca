/**
 * Arca Knowledge Base Cleanup Cron Handler (Phase 4.2.6.7)
 *
 * Route: POST /api/cron/cleanup
 * Route: GET /api/cron/cleanup (strictly diagnostic, read-only)
 *
 * Implements bounded, idempotent orphan chunk and vector cleanup:
 * - Scans D1 for orphaned chunks (c.generation != d.active_generation)
 * - Safely prunes stale vector records from Cloudflare Vectorize
 * - Safely deletes orphaned chunk records from Cloudflare D1
 * - Mutual exclusion: Acquires or verifies ingestion lease to prevent races with active ingestion workers
 * - Bounded execution: Limits processing to bounded slices per invocation to prevent Worker timeouts
 * - Authentication: Protected by mandatory CRON_SECRET bearer token header (fails closed)
 * - Read-only GET: Returns diagnostic status without modifying database or vector index
 */

import { resolveCloudflareEnv } from '../../../../generation/env.ts'
import {
  D1IngestionLeaseProvider,
  IngestionLeaseManager,
  LockAcquisitionError,
} from '../../../../ingestion/lease.ts'
import { CloudflareStorageProvider } from '../../../../ingestion/storage.ts'
import { emitStructuredLog, resolveRequestId } from '../../logger.ts'

export interface CleanupCronDiagnosticResponse {
  readonly status: 'ok' | 'degraded'
  readonly service: 'arca-cleanup-cron'
  readonly diagnosticOnly: true
  readonly configured: boolean
  readonly timestamp: string
}

export interface CleanupCronResponse {
  readonly success: boolean
  readonly prunedChunks: number
  readonly timestamp: string
  readonly durationMs: number
  readonly message?: string
  readonly error?: string
}

/**
 * GET /api/cron/cleanup
 * Strictly read-only and diagnostic. Never mutates D1 or Vectorize.
 */
export async function GET(request: Request): Promise<Response> {
  const requestId = resolveRequestId(request)
  let isConfigured = false

  try {
    const env = await resolveCloudflareEnv()
    isConfigured = Boolean(
      env.CLOUDFLARE_ACCOUNT_ID &&
      env.CLOUDFLARE_API_TOKEN &&
      env.CLOUDFLARE_D1_DATABASE_ID
    )
  } catch {
    isConfigured = false
  }

  const responseBody: CleanupCronDiagnosticResponse = {
    status: isConfigured ? 'ok' : 'degraded',
    service: 'arca-cleanup-cron',
    diagnosticOnly: true,
    configured: isConfigured,
    timestamp: new Date().toISOString(),
  }

  return Response.json(responseBody, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
      'X-Request-Id': requestId,
    },
  })
}

/**
 * POST /api/cron/cleanup
 * Authenticated, lease-protected, bounded, and idempotent orphan chunk cleanup.
 */
export async function POST(request: Request): Promise<Response> {
  const startTime = Date.now()
  const requestId = resolveRequestId(request)

  // 1. Resolve Cloudflare environment and bindings
  let env: Awaited<ReturnType<typeof resolveCloudflareEnv>> | undefined
  try {
    env = await resolveCloudflareEnv()
  } catch {
    // Non-fatal; env will be undefined
  }

  // 2. Mandatory CRON_SECRET Authentication: Fail closed if not configured or mismatched
  const cronSecret = env?.CRON_SECRET ?? process.env.CRON_SECRET
  if (!cronSecret) {
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: 'POST',
      route: '/api/cron/cleanup',
      outcome: 'server_error',
      statusCode: 500,
      durationMs: Date.now() - startTime,
      error: {
        code: 'CRON_SECRET_UNCONFIGURED',
        message: 'Endpoint misconfigured: CRON_SECRET environment variable is required.',
      },
    })
    return Response.json(
      {
        success: false,
        error: 'Endpoint misconfigured: CRON_SECRET environment variable is required.',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  const authHeader = request.headers.get('authorization')
  if (!authHeader || !authHeader.startsWith('Bearer ') || authHeader.slice(7) !== cronSecret) {
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: 'POST',
      route: '/api/cron/cleanup',
      outcome: 'client_error',
      statusCode: 401,
      durationMs: Date.now() - startTime,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or missing bearer authorization.',
      },
    })
    return Response.json(
      {
        success: false,
        error: 'Unauthorized: missing or invalid bearer token.',
      },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  if (!env) {
    return Response.json(
      {
        success: false,
        error: 'Failed to resolve Cloudflare environment.',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  const accountId = env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = env.CLOUDFLARE_API_TOKEN
  const d1DatabaseId = env.CLOUDFLARE_D1_DATABASE_ID

  if (!accountId || !apiToken || !d1DatabaseId) {
    return Response.json(
      {
        success: false,
        prunedChunks: 0,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - startTime,
        message: 'Cloudflare credentials unconfigured; automated cleanup skipped in this environment.',
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  // 3. Mutual exclusion: Acquire dedicated cleanup lease on global lock to prevent races with active ingestion
  const executeD1Query = async <T>(
    sql: string,
    params: readonly unknown[]
  ): Promise<readonly T[]> => {
    const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${d1DatabaseId}/query`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) {
      throw new Error(`D1 query failed with status ${res.status}`)
    }
    const data = (await res.json()) as {
      readonly result?: readonly { readonly results?: readonly T[] }[]
    }
    return data.result?.[0]?.results ?? []
  }

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const ownerId = `cron_cleanup_${requestId.slice(0, 8)}`
  const leaseManager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId,
    ttlMs: 30_000,
    heartbeatIntervalMs: 10_000,
  })

  let leaseAcquired = false
  try {
    try {
      await leaseManager.start()
      leaseAcquired = true
    } catch (err) {
      if (err instanceof LockAcquisitionError) {
        return Response.json(
          {
            success: false,
            error: 'Ingestion lease currently held by another worker. Cleanup postponed to avoid race.',
          },
          { status: 409, headers: { 'Cache-Control': 'no-store' } }
        )
      }
      throw err
    }

    // 4. Execute bounded, idempotent orphan cleanup
    const storageProvider = new CloudflareStorageProvider({
      accountId,
      apiToken,
      d1DatabaseId,
      vectorizeIndexName: 'arca-knowledge-base',
      leaseManager,
    })

    const result = await storageProvider.pruneOrphanedChunks()

    const durationMs = Date.now() - startTime
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: 'POST',
      route: '/api/cron/cleanup',
      outcome: 'success',
      statusCode: 200,
      durationMs,
    })

    return Response.json(
      {
        success: true,
        prunedChunks: result.prunedChunks,
        timestamp: new Date().toISOString(),
        durationMs,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (err) {
    const durationMs = Date.now() - startTime
    const errorMsg = err instanceof Error ? err.message : 'Unknown cleanup error'
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: 'POST',
      route: '/api/cron/cleanup',
      outcome: 'server_error',
      statusCode: 500,
      durationMs,
      error: {
        code: 'CLEANUP_FAILED',
        message: 'Orphan chunk cleanup failed execution.',
      },
    })

    return Response.json(
      {
        success: false,
        prunedChunks: 0,
        timestamp: new Date().toISOString(),
        durationMs,
        error: errorMsg,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  } finally {
    if (leaseAcquired) {
      try {
        await leaseManager.stop()
      } catch {
        // Safe finally release
      }
    }
  }
}
