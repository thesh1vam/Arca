/**
 * Arca Auth Route Handler (Phase 11.7 / Security Phase 2)
 *
 * Wraps Better Auth GET/POST execution with edge rate limiting (RATE_LIMITER)
 * and dynamic request origin forwarding.
 */

import { extractRequestOrigin, getAuth } from '../../../../auth/index.ts'
import { resolveCloudflareEnv, type CloudflareEnv } from '../../../../generation/env.ts'
import {
  applyRateLimitHeaders,
  createRateLimitErrorResponse,
  RATE_LIMIT_CONFIGS,
  resolveRateLimiter,
  type RateLimiter,
} from '../../rate-limiter.ts'

export async function handleAuthRouteRequest(
  request: Request,
  envOverride?: CloudflareEnv,
  rateLimiterOverride?: RateLimiter
): Promise<Response> {
  let env: CloudflareEnv | undefined = envOverride
  if (!env) {
    try {
      env = await resolveCloudflareEnv()
    } catch {
      // Non-fatal fallback
    }
  }

  const limiter = resolveRateLimiter(env, rateLimiterOverride)
  const rateLimitDecision = await limiter.check(request, RATE_LIMIT_CONFIGS.auth)
  if (!rateLimitDecision.allowed) {
    return createRateLimitErrorResponse(rateLimitDecision)
  }

  const origin = extractRequestOrigin(request)
  const auth = await getAuth(envOverride, origin)
  const response = await auth.handler(request)
  return applyRateLimitHeaders(response, rateLimitDecision)
}
