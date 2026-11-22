/**
 * Arca Knowledge Base Cleanup Cron Handler (Phase 4.2.6.6)
 *
 * Route: POST /api/cron/cleanup
 * Optional Route: GET /api/cron/cleanup (diagnostic / manual trigger)
 *
 * Implements bounded, idempotent orphan chunk and vector cleanup:
 * - Scans D1 for orphaned chunks (c.generation != d.active_generation)
 * - Safely prunes stale vector records from Cloudflare Vectorize
 * - Safely deletes orphaned chunk records from Cloudflare D1
 * - Mutual exclusion: Acquires or verifies ingestion lease to prevent races with active ingestion workers
 * - Bounded execution: Limits processing to bounded slices per invocation to prevent Worker timeouts
 * - Authentication: Protected by CRON_SECRET bearer token header
 */

import { resolveCloudflareEnv } from '../../../../generation/env.ts'
import {
  D1IngestionLeaseProvider,
  IngestionLeaseManager,
} from '../../../../ingestion/lease.ts'
import { CloudflareStorageProvider } from '../../../../ingestion/storage.ts'
import { emitStructuredLog, resolveRequestId } from '../../logger.ts'

export interface CleanupCronResponse {
  readonly success: boolean
  readonly prunedChunks: number
  readonly timestamp: string
  readonly durationMs: number
  readonly message?: string
  readonly error?: string
}

async function handleCleanup(request: Request): Promise<Response> {
  const startTime = Date.now()
  const requestId = resolveRequestId(request)

  // 1. Authorization: Verify CRON_SECRET if configured
  const cronSecret = process.env.CRON_SECRET
  if (cronSecret) {
    const authHeader = request.headers.get('authorization')
    const expectedHeader = `Bearer ${cronSecret}`
    if (authHeader !== expectedHeader) {
      emitStructuredLog({
        timestamp: new Date().toISOString(),
        requestId,
        method: request.method,
        route: '/api/cron/cleanup',
        outcome: 'client_error',
        statusCode: 401,
        durationMs: Date.now() - startTime,
        error: {
          code: 'UNAUTHORIZED',
          message: 'Invalid or missing CRON_SECRET bearer authorization.',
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
  }

  // 2. Resolve Cloudflare environment and bindings
  let env: Awaited<ReturnType<typeof resolveCloudflareEnv>>
  try {
    env = await resolveCloudflareEnv()
  } catch (err) {
    return Response.json(
      {
        success: false,
        error: `Failed to resolve Cloudflare environment: ${err instanceof Error ? err.message : String(err)}`,
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    )
  }

  // Check if D1 and credentials are configured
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

  // 3. Mutual exclusion: Acquire dedicated cleanup lease to prevent races with active ingestion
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

  try {
    const acquired = await leaseManager.start()
    if (!acquired) {
      return Response.json(
        {
          success: false,
          error: 'Ingestion lease currently held by another worker. Cleanup postponed to avoid race.',
        },
        { status: 409, headers: { 'Cache-Control': 'no-store' } }
      )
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

    await leaseManager.stop()

    const durationMs = Date.now() - startTime
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: request.method,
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
    try {
      await leaseManager.stop()
    } catch {
      // Ignore lease release error on failure
    }

    const durationMs = Date.now() - startTime
    const errorMsg = err instanceof Error ? err.message : String(err)
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method: request.method,
      route: '/api/cron/cleanup',
      outcome: 'server_error',
      statusCode: 500,
      durationMs,
      error: {
        code: 'CLEANUP_FAILED',
        message: errorMsg,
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
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleCleanup(request)
}

export async function GET(request: Request): Promise<Response> {
  return handleCleanup(request)
}
