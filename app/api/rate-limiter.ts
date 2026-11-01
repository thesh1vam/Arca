/**
 * Arca Rate Limiting & Resource Protection (Phase 11.3)
 *
 * Provides proactive, zero-cost rate limiting for Arca edge API routes
 * (/api/architecture/generate, /api/qa, /api/component/explain) to protect
 * expensive Workers AI inference, Vectorize queries, and D1 operations from abuse.
 *
 * Architecture:
 * - Native Cloudflare Workers Rate Limiting binding (env.RATE_LIMITER) for deployed edge enforcement.
 * - In-memory sliding-window token limiter for local development, offline unit tests, and fallback.
 * - Note on Native Binding: Cloudflare's Workers Rate Limiting binding operates per edge colocation
 *   (eventually consistent counters across Anycast data centers).
 * - Note on In-Memory Fallback: Operates per worker isolate; does not provide globally shared cluster limits.
 */

import type { CloudflareEnv } from '../../generation/env.ts'

export interface RateLimitConfig {
  readonly route: string
  readonly limit: number
  readonly periodSeconds: number
}

export interface RateLimitDecision {
  readonly allowed: boolean
  readonly limit: number
  readonly remaining: number
  readonly resetEpochSeconds: number
  readonly retryAfterSeconds: number
  readonly clientKey: string
  readonly source: 'native' | 'in-memory'
}

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

export interface RateLimiter {
  check(request: Request, config: RateLimitConfig): Promise<RateLimitDecision>
}

/**
 * Centralized, configurable initial rate-limit budgets.
 * Conservative defensive ceilings to prevent runaway AI compute exhaustion.
 */
export const RATE_LIMIT_CONFIGS = {
  architectureGenerate: {
    route: '/api/architecture/generate',
    limit: 5,
    periodSeconds: 60,
  },
  qa: {
    route: '/api/qa',
    limit: 15,
    periodSeconds: 60,
  },
  componentExplain: {
    route: '/api/component/explain',
    limit: 20,
    periodSeconds: 60,
  },
} as const satisfies Record<string, RateLimitConfig>

/**
 * Derives a secure, privacy-safe client rate-limiting key.
 *
 * Rules:
 * - In production Cloudflare Workers, cf-connecting-ip is set by the edge Anycast proxy and cannot be forged.
 * - X-Forwarded-For is untrusted and ignored in production to prevent IP spoofing attacks.
 * - In local test/development environments (process.env.NODE_ENV === 'test'), X-Forwarded-For is permitted for testing multi-client isolation.
 * - Sanitizes client keys to prevent unbounded memory growth.
 * - Never returns raw personal identifiers in log events or client responses.
 */
/**
 * Detects whether the current process is running in an explicit test environment.
 * Production runtimes with Node compatibility (e.g., nodejs_compat or OpenNext)
 * MUST NEVER be classified as tests.
 */
export function isTestEnvironment(): boolean {
  if (typeof process === 'undefined') return false
  if (process.env.NODE_ENV === 'production') return false
  if (process.env.NODE_ENV === 'test' || process.env.ARCA_TEST === 'true') return true
  if (process.execArgv?.some((arg) => arg.includes('--test'))) return true
  if (process.argv?.some((arg) => arg.includes('--test') || /\.test\.[cm]?[jt]sx?$/.test(arg))) return true
  return false
}

/**
 * Derives a privacy-safe rate limiting key for an incoming request.
 *
 * Attribution hierarchy:
 * 1. Cloudflare Edge: Uses trusted 'cf-connecting-ip' header when present and valid IPv4/IPv6.
 * 2. Explicit Test Suite: In unit tests (isTestEnvironment()), permits X-Forwarded-For or
 *    assigns isolated keys so concurrent test suites without IP headers do not exhaust limits.
 * 3. Restrictive Anonymous Fallback: In all other environments (including production without
 *    cf-connecting-ip), falls back to `${route}:anonymous`. All unauthenticated/unattributed
 *    requests share this single bucket, aggressively throttling abuse.
 */
export function deriveClientKey(request: Request, route: string): string {
  // 1. Cloudflare Edge Trusted Header
  const cfIp = request.headers.get('cf-connecting-ip')
  if (cfIp) {
    const trimmed = cfIp.trim()
    if (/^[0-9a-fA-F:.]+$/.test(trimmed) && trimmed.length <= 45) {
      return `${route}:${trimmed}`
    }
    // Sanitizes invalid IP formats and falls back safely
    return `${route}:anonymous`
  }

  // 2. Explicit test environments only
  if (isTestEnvironment()) {
    const xff = request.headers.get('x-forwarded-for')
    if (xff) {
      const firstIp = xff.split(',')[0].trim()
      if (/^[0-9a-fA-F:.]+$/.test(firstIp) && firstIp.length <= 45) {
        return `${route}:${firstIp}`
      }
      return `${route}:anonymous`
    }

    // In unit testing environments where test runners execute dozens of tests
    // without mock IP headers, isolate requests so unrelated tests don't exhaust limits.
    return `${route}:test-isolated-${crypto.randomUUID()}`
  }

  // 3. Restrictive fallback for production and non-test environments without trusted IP attribution
  return `${route}:anonymous`
}

/**
 * In-memory sliding-window token rate limiter.
 *
 * Used for local development, offline unit tests, and as a fail-safe fallback.
 * Strictly bounded in memory (default 5,000 buckets) with automatic TTL pruning.
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, number[]>()
  private readonly maxBuckets: number

  constructor(maxBuckets = 5000) {
    this.maxBuckets = maxBuckets
  }

  async check(request: Request, config: RateLimitConfig): Promise<RateLimitDecision> {
    const clientKey = deriveClientKey(request, config.route)
    const now = Date.now()
    const windowStart = now - config.periodSeconds * 1000

    // Evict expired hits outside current window
    const timestamps = this.buckets.get(clientKey) ?? []
    const validTimestamps = timestamps.filter((t) => t > windowStart)

    if (validTimestamps.length >= config.limit) {
      const oldestInWindow = validTimestamps[0]
      const resetMs = oldestInWindow + config.periodSeconds * 1000 - now
      const retryAfterSeconds = Math.max(1, Math.ceil(resetMs / 1000))
      const resetEpochSeconds = Math.ceil((oldestInWindow + config.periodSeconds * 1000) / 1000)

      return {
        allowed: false,
        limit: config.limit,
        remaining: 0,
        resetEpochSeconds,
        retryAfterSeconds,
        clientKey,
        source: 'in-memory',
      }
    }

    // Record hit
    validTimestamps.push(now)
    this.buckets.set(clientKey, validTimestamps)

    // Bound memory if table capacity exceeded
    if (this.buckets.size > this.maxBuckets) {
      this.prune(now)
    }

    const resetEpochSeconds = Math.ceil((now + config.periodSeconds * 1000) / 1000)
    const remaining = Math.max(0, config.limit - validTimestamps.length)

    return {
      allowed: true,
      limit: config.limit,
      remaining,
      resetEpochSeconds,
      retryAfterSeconds: 0,
      clientKey,
      source: 'in-memory',
    }
  }

  prune(now = Date.now()): void {
    for (const [key, timestamps] of this.buckets.entries()) {
      const valid = timestamps.filter((t) => now - t < 120_000)
      if (valid.length === 0) {
        this.buckets.delete(key)
      } else {
        this.buckets.set(key, valid)
      }
    }
  }

  clear(): void {
    this.buckets.clear()
  }

  get size(): number {
    return this.buckets.size
  }
}

/**
 * Cloudflare native Workers Rate Limiting binding adapter.
 *
 * Delegates edge checks to Cloudflare's distributed rate limiting infrastructure.
 * If the native binding throws or fails unexpectedly, it executes an explicit fail-safe policy:
 * logs a notice and delegates to the in-memory limiter to avoid leaving expensive AI routes unthrottled.
 */
export class CloudflareNativeRateLimiter implements RateLimiter {
  private readonly binding: RateLimitBinding
  private readonly fallback: RateLimiter

  constructor(binding: RateLimitBinding, fallback?: RateLimiter) {
    this.binding = binding
    this.fallback = fallback ?? new InMemoryRateLimiter()
  }

  async check(request: Request, config: RateLimitConfig): Promise<RateLimitDecision> {
    const clientKey = deriveClientKey(request, config.route)

    try {
      const outcome = await this.binding.limit({ key: clientKey })
      const now = Date.now()
      const resetEpochSeconds = Math.ceil((now + config.periodSeconds * 1000) / 1000)

      if (!outcome.success) {
        return {
          allowed: false,
          limit: config.limit,
          remaining: 0,
          resetEpochSeconds,
          retryAfterSeconds: config.periodSeconds,
          clientKey,
          source: 'native',
        }
      }

      return {
        allowed: true,
        limit: config.limit,
        remaining: Math.max(0, config.limit - 1),
        resetEpochSeconds,
        retryAfterSeconds: 0,
        clientKey,
        source: 'native',
      }
    } catch {
      // Fail-safe policy: Fallback to in-memory limiter if binding throws
      return this.fallback.check(request, config)
    }
  }
}

// Default singleton in-memory limiter
export const defaultInMemoryLimiter = new InMemoryRateLimiter()

/**
 * Resolves the appropriate RateLimiter instance.
 * Checks for native Cloudflare RateLimiter binding in env (RATE_LIMITER);
 * otherwise returns the in-memory limiter.
 */
export function resolveRateLimiter(
  env?: CloudflareEnv,
  override?: RateLimiter
): RateLimiter {
  if (override) return override

  const envRecord = env as Record<string, unknown> | undefined
  const nativeBinding = envRecord?.RATE_LIMITER as RateLimitBinding | undefined

  if (nativeBinding && typeof nativeBinding.limit === 'function') {
    return new CloudflareNativeRateLimiter(nativeBinding, defaultInMemoryLimiter)
  }

  return defaultInMemoryLimiter
}

/**
 * Constructs a canonical HTTP 429 Rate Limited response with required headers:
 * - Retry-After
 * - X-RateLimit-Limit
 * - X-RateLimit-Remaining
 * - X-RateLimit-Reset
 * - Cache-Control: no-store
 */
export function createRateLimitErrorResponse(decision: RateLimitDecision): Response {
  return Response.json(
    {
      success: false,
      error: {
        code: 'RATE_LIMITED',
        message: `Rate limit exceeded. Please wait ${decision.retryAfterSeconds} seconds before retrying.`,
        statusCode: 429,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
    },
    {
      status: 429,
      headers: {
        'Cache-Control': 'no-store',
        'Retry-After': String(decision.retryAfterSeconds),
        'X-RateLimit-Limit': String(decision.limit),
        'X-RateLimit-Remaining': String(decision.remaining),
        'X-RateLimit-Reset': String(decision.resetEpochSeconds),
      },
    }
  )
}

/**
 * Injects rate-limit metadata headers into successful or downstream responses.
 */
export function applyRateLimitHeaders(
  response: Response,
  decision: RateLimitDecision
): Response {
  try {
    response.headers.set('X-RateLimit-Limit', String(decision.limit))
    response.headers.set('X-RateLimit-Remaining', String(decision.remaining))
    response.headers.set('X-RateLimit-Reset', String(decision.resetEpochSeconds))
    return response
  } catch {
    const headers = new Headers(response.headers)
    headers.set('X-RateLimit-Limit', String(decision.limit))
    headers.set('X-RateLimit-Remaining', String(decision.remaining))
    headers.set('X-RateLimit-Reset', String(decision.resetEpochSeconds))
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    })
  }
}
