/**
 * Arca Knowledge Base Cleanup Cron Handler (Phase 4.2.6.7)
 *
 * Implements bounded, idempotent orphan chunk and vector cleanup:
 * - Scans D1 for orphaned chunks (c.generation != d.active_generation)
 * - Safely prunes stale vector records from Cloudflare Vectorize
 * - Safely deletes orphaned chunk records from Cloudflare D1
 * - Prefers native Cloudflare Worker bindings (env.DB, env.VECTORIZE / env.VECTOR_INDEX)
 *   and falls back to REST API credentials when native bindings are absent
 * - Mutual exclusion: Acquires ingestion lease to prevent races with active ingestion workers
 * - Bounded execution: Limits processing to bounded slices per invocation to prevent Worker timeouts
 * - Authentication: Protected by mandatory CRON_SECRET bearer token header (fails closed)
 * - Read-only GET: Returns diagnostic status without modifying database or vector index
 */

import {
  isValidD1Database,
  isValidVectorizeIndex,
  PLACEHOLDER_D1_DATABASE_ID,
  resolveCloudflareEnv,
  type CloudflareEnv,
} from '../../../../generation/env.ts'
import {
  D1IngestionLeaseProvider,
  IngestionLeaseManager,
  LockAcquisitionError,
} from '../../../../ingestion/lease.ts'
import {
  CloudflareStorageProvider,
  type StorageD1DatabaseBinding,
  type StorageVectorizeBinding,
} from '../../../../ingestion/storage.ts'
import { emitStructuredLog, resolveRequestId } from '../../logger.ts'
import {
  applyRateLimitHeaders,
  createRateLimitErrorResponse,
  RATE_LIMIT_CONFIGS,
  resolveRateLimiter,
  type RateLimitDecision,
  type RateLimiter,
} from '../../rate-limiter.ts'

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

function hasValidRestCredentials(env?: CloudflareEnv): boolean {
  return Boolean(
    env?.CLOUDFLARE_ACCOUNT_ID &&
    env.CLOUDFLARE_ACCOUNT_ID.trim().length > 0 &&
    env.CLOUDFLARE_API_TOKEN &&
    env.CLOUDFLARE_API_TOKEN.trim().length > 0 &&
    env.CLOUDFLARE_D1_DATABASE_ID &&
    env.CLOUDFLARE_D1_DATABASE_ID.trim().length > 0 &&
    env.CLOUDFLARE_D1_DATABASE_ID !== PLACEHOLDER_D1_DATABASE_ID
  )
}

function createRestD1Executor(
  accountId: string,
  apiToken: string,
  d1DatabaseId: string
): <T>(sql: string, params: readonly unknown[]) => Promise<readonly T[]> {
  return async <T>(sql: string, params: readonly unknown[]): Promise<readonly T[]> => {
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
}

function createBindingD1Executor(
  dbBinding: StorageD1DatabaseBinding
): <T>(sql: string, params: readonly unknown[]) => Promise<readonly T[]> {
  return async <T>(sql: string, params: readonly unknown[]): Promise<readonly T[]> => {
    const stmt = dbBinding.prepare(sql)
    const bound = params.length > 0 ? stmt.bind(...params) : stmt.bind()
    const res = await bound.all<T>()
    if (!res || res.success === false || res.error) {
      throw new Error(`D1 binding query failed: ${res?.error ?? 'Unknown error'}`)
    }
    return Array.isArray(res.results) ? res.results : []
  }
}

async function constantTimeBearerMatch(
  authHeader: string | null,
  expectedSecret: string
): Promise<boolean> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false
  }
  const candidate = authHeader.slice(7)
  const encoder = new TextEncoder()
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(candidate)),
    crypto.subtle.digest('SHA-256', encoder.encode(expectedSecret)),
  ])
  const a = new Uint8Array(candidateDigest)
  const b = new Uint8Array(expectedDigest)
  let diff = a.length ^ b.length
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

type CronAuthResult =
  | {
      readonly ok: true
      readonly env: CloudflareEnv
      readonly rateLimitDecision: RateLimitDecision
    }
  | {
      readonly ok: false
      readonly response: Response
    }

async function authorizeAndRateLimitCronRequest(
  request: Request,
  method: 'GET' | 'POST',
  requestId: string,
  startTime: number,
  envOverride?: CloudflareEnv,
  rateLimiterOverride?: RateLimiter
): Promise<CronAuthResult> {
  let env: CloudflareEnv | undefined
  try {
    env = await resolveCloudflareEnv(envOverride)
  } catch {
    // Non-fatal; env will be undefined
  }

  const limiter = resolveRateLimiter(env, rateLimiterOverride)
  const rateLimitDecision = await limiter.check(request, RATE_LIMIT_CONFIGS.cronCleanup)
  if (!rateLimitDecision.allowed) {
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method,
      route: '/api/cron/cleanup',
      outcome: 'client_error',
      statusCode: 429,
      durationMs: Date.now() - startTime,
      error: {
        code: 'RATE_LIMITED',
        message: `Rate limit exceeded. Retry after ${rateLimitDecision.retryAfterSeconds}s`,
      },
    })
    return {
      ok: false,
      response: createRateLimitErrorResponse(rateLimitDecision),
    }
  }

  const envCronSecret =
    typeof env?.CRON_SECRET === 'string' && env.CRON_SECRET.trim().length > 0
      ? env.CRON_SECRET
      : undefined
  const processCronSecret =
    typeof process !== 'undefined' &&
    typeof process.env?.CRON_SECRET === 'string' &&
    process.env.CRON_SECRET.trim().length > 0
      ? process.env.CRON_SECRET
      : undefined
  const cronSecret = envCronSecret ?? processCronSecret

  if (!cronSecret) {
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method,
      route: '/api/cron/cleanup',
      outcome: 'server_error',
      statusCode: 500,
      durationMs: Date.now() - startTime,
      error: {
        code: 'CRON_SECRET_UNCONFIGURED',
        message: 'Endpoint misconfigured: CRON_SECRET environment variable is required.',
      },
    })
    return {
      ok: false,
      response: applyRateLimitHeaders(
        Response.json(
          {
            success: false,
            error: 'Endpoint misconfigured: CRON_SECRET environment variable is required.',
          },
          { status: 500, headers: { 'Cache-Control': 'no-store' } }
        ),
        rateLimitDecision
      ),
    }
  }

  const isAuthorized = await constantTimeBearerMatch(
    request.headers.get('authorization'),
    cronSecret
  )
  if (!isAuthorized) {
    emitStructuredLog({
      timestamp: new Date().toISOString(),
      requestId,
      method,
      route: '/api/cron/cleanup',
      outcome: 'client_error',
      statusCode: 401,
      durationMs: Date.now() - startTime,
      error: {
        code: 'UNAUTHORIZED',
        message: 'Invalid or missing bearer authorization.',
      },
    })
    return {
      ok: false,
      response: applyRateLimitHeaders(
        Response.json(
          {
            success: false,
            error: 'Unauthorized: missing or invalid bearer token.',
          },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }
        ),
        rateLimitDecision
      ),
    }
  }

  if (!env) {
    return {
      ok: false,
      response: applyRateLimitHeaders(
        Response.json(
          {
            success: false,
            error: 'Failed to resolve Cloudflare environment.',
          },
          { status: 500, headers: { 'Cache-Control': 'no-store' } }
        ),
        rateLimitDecision
      ),
    }
  }

  return { ok: true, env, rateLimitDecision }
}

/**
 * GET /api/cron/cleanup
 * Authenticated, rate-limited, strictly read-only diagnostic check. Never mutates D1 or Vectorize.
 */
export async function handleCleanupGet(
  request: Request,
  envOverride?: CloudflareEnv,
  rateLimiterOverride?: RateLimiter
): Promise<Response> {
  const startTime = Date.now()
  const requestId = resolveRequestId(request)

  const authCheck = await authorizeAndRateLimitCronRequest(
    request,
    'GET',
    requestId,
    startTime,
    envOverride,
    rateLimiterOverride
  )
  if (!authCheck.ok) {
    return authCheck.response
  }

  const { env, rateLimitDecision } = authCheck
  const vectorizeBinding = env.VECTORIZE ?? env.VECTOR_INDEX
  const hasNativeBindings =
    isValidD1Database(env.DB) && isValidVectorizeIndex(vectorizeBinding)
  const isConfigured = hasNativeBindings || hasValidRestCredentials(env)

  const responseBody: CleanupCronDiagnosticResponse = {
    status: isConfigured ? 'ok' : 'degraded',
    service: 'arca-cleanup-cron',
    diagnosticOnly: true,
    configured: isConfigured,
    timestamp: new Date().toISOString(),
  }

  return applyRateLimitHeaders(
    Response.json(responseBody, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'X-Request-Id': requestId,
      },
    }),
    rateLimitDecision
  )
}

/**
 * POST /api/cron/cleanup
 * Authenticated, rate-limited, lease-protected, bounded, and idempotent orphan chunk cleanup.
 */
export async function handleCleanupPost(
  request: Request,
  envOverride?: CloudflareEnv,
  rateLimiterOverride?: RateLimiter
): Promise<Response> {
  const startTime = Date.now()
  const requestId = resolveRequestId(request)

  const authCheck = await authorizeAndRateLimitCronRequest(
    request,
    'POST',
    requestId,
    startTime,
    envOverride,
    rateLimiterOverride
  )
  if (!authCheck.ok) {
    return authCheck.response
  }

  const { env, rateLimitDecision } = authCheck

  const vectorizeBinding = env.VECTORIZE ?? env.VECTOR_INDEX
  const hasNativeBindings =
    isValidD1Database(env.DB) && isValidVectorizeIndex(vectorizeBinding)
  const hasRest = hasValidRestCredentials(env)

  if (!hasNativeBindings && !hasRest) {
    return applyRateLimitHeaders(
      Response.json(
        {
          success: false,
          prunedChunks: 0,
          timestamp: new Date().toISOString(),
          durationMs: Date.now() - startTime,
          message: 'Cloudflare credentials unconfigured; automated cleanup skipped in this environment.',
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      ),
      rateLimitDecision
    )
  }

  // 3. Mutual exclusion: Acquire dedicated cleanup lease on global lock to prevent races with active ingestion
  const executeD1Query = hasNativeBindings
    ? createBindingD1Executor(env.DB as StorageD1DatabaseBinding)
    : createRestD1Executor(
        env.CLOUDFLARE_ACCOUNT_ID!,
        env.CLOUDFLARE_API_TOKEN!,
        env.CLOUDFLARE_D1_DATABASE_ID!
      )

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

    // 4. Execute bounded, idempotent orphan cleanup (native bindings preferred over REST)
    const vectorizeIndexName =
      env.CLOUDFLARE_VECTORIZE_INDEX_NAME && env.CLOUDFLARE_VECTORIZE_INDEX_NAME.trim().length > 0
        ? env.CLOUDFLARE_VECTORIZE_INDEX_NAME
        : 'arca-knowledge-base'

    const storageProvider = hasNativeBindings
      ? new CloudflareStorageProvider({
          binding: env.DB as StorageD1DatabaseBinding,
          vectorizeBinding: vectorizeBinding as StorageVectorizeBinding,
          leaseManager,
        })
      : new CloudflareStorageProvider({
          accountId: env.CLOUDFLARE_ACCOUNT_ID!,
          apiToken: env.CLOUDFLARE_API_TOKEN!,
          d1DatabaseId: env.CLOUDFLARE_D1_DATABASE_ID!,
          vectorizeIndexName,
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
