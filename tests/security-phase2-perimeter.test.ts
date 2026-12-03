/**
 * Arca Security Phase 2 — Edge Perimeter, Auth & Rate-Limit Hardening Tests
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { handleCleanupGet, handleCleanupPost } from '../app/api/cron/cleanup/handler.ts'
import { handleAuthRouteRequest } from '../app/api/auth/[...all]/handler.ts'
import type { RateLimitConfig, RateLimitDecision, RateLimiter } from '../app/api/rate-limiter.ts'
import { createAuth, resetAuthInstance } from '../auth/index.ts'
import { createWorkerHandler } from '../worker-handler.ts'

function createBlockingRateLimiter(retryAfterSeconds = 42): RateLimiter {
  return {
    async check(_request: Request, config: RateLimitConfig): Promise<RateLimitDecision> {
      return {
        allowed: false,
        limit: config.limit,
        remaining: 0,
        retryAfterSeconds,
        resetEpochSeconds: Math.floor(Date.now() / 1000) + retryAfterSeconds,
        clientKey: 'test-client',
        source: 'in-memory',
      }
    },
  }
}

function createPermissiveRateLimiter(): RateLimiter {
  return {
    async check(_request: Request, config: RateLimitConfig): Promise<RateLimitDecision> {
      return {
        allowed: true,
        limit: config.limit,
        remaining: config.limit - 1,
        retryAfterSeconds: 0,
        resetEpochSeconds: Math.floor(Date.now() / 1000) + config.periodSeconds,
        clientKey: 'test-client',
        source: 'in-memory',
      }
    },
  }
}

test('Cron cleanup GET & POST fail closed with 500 when CRON_SECRET is unset and 401 when invalid', async () => {
  const prevSecret = process.env.CRON_SECRET
  delete process.env.CRON_SECRET
  try {
    for (const method of ['GET', 'POST'] as const) {
      const handler = method === 'GET' ? handleCleanupGet : handleCleanupPost
      const unsetRes = await handler(
        new Request('https://arca.example.workers.dev/api/cron/cleanup', { method }),
        {},
        createPermissiveRateLimiter()
      )
      assert.equal(unsetRes.status, 500, `${method} must return 500 when CRON_SECRET is unset`)

      const missingAuthRes = await handler(
        new Request('https://arca.example.workers.dev/api/cron/cleanup', { method }),
        { CRON_SECRET: 'expected-cron-secret-value-123' },
        createPermissiveRateLimiter()
      )
      assert.equal(missingAuthRes.status, 401, `${method} must reject missing Authorization header`)

      const wrongSameLenRes = await handler(
        new Request('https://arca.example.workers.dev/api/cron/cleanup', {
          method,
          headers: { Authorization: 'Bearer expected-cron-secret-value-999' },
        }),
        { CRON_SECRET: 'expected-cron-secret-value-123' },
        createPermissiveRateLimiter()
      )
      assert.equal(wrongSameLenRes.status, 401, `${method} must reject mismatched bearer token`)
    }
  } finally {
    if (prevSecret === undefined) {
      delete process.env.CRON_SECRET
    } else {
      process.env.CRON_SECRET = prevSecret
    }
  }
})

test('Cron cleanup GET & POST enforce edge rate limiting with 429 and Retry-After', async () => {
  for (const method of ['GET', 'POST'] as const) {
    const handler = method === 'GET' ? handleCleanupGet : handleCleanupPost
    const res = await handler(
      new Request('https://arca.example.workers.dev/api/cron/cleanup', {
        method,
        headers: { Authorization: 'Bearer valid-secret' },
      }),
      { CRON_SECRET: 'valid-secret' },
      createBlockingRateLimiter(30)
    )
    assert.equal(res.status, 429, `${method} must return 429 when rate limiter blocks`)
    assert.equal(res.headers.get('Retry-After'), '30')
  }
})

test('Auth route handler enforces edge rate limiting with 429 and Retry-After before invoking Better Auth', async () => {
  for (const method of ['GET', 'POST'] as const) {
    const req = new Request('https://arca.example.workers.dev/api/auth/get-session', {
      method,
    })
    const res = await handleAuthRouteRequest(req, {}, createBlockingRateLimiter(55))
    assert.equal(res.status, 429, `${method} /api/auth/[...all] must return 429 when rate limited`)
    assert.equal(res.headers.get('Retry-After'), '55')
  }
})

test('createAuth excludes localhost origins from trustedOrigins and enables useSecureCookies on HTTPS / production', () => {
  const prevNodeEnv = process.env.NODE_ENV

  try {
    resetAuthInstance()
    const httpsAuth = createAuth({
      secret: 'prod-secret-minimum-32-characters-long',
      baseURL: 'https://arca.example.workers.dev',
    })

    const httpsTrusted = httpsAuth.options.trustedOrigins as string[]
    assert.ok(httpsTrusted.includes('https://arca.example.workers.dev'))
    assert.equal(httpsTrusted.includes('http://localhost:3000'), false)
    assert.equal(httpsTrusted.includes('http://127.0.0.1:3000'), false)
    assert.equal(httpsTrusted.includes('http://localhost:8787'), false)
    assert.equal(httpsTrusted.includes('http://127.0.0.1:8787'), false)
    assert.equal(httpsAuth.options.advanced?.useSecureCookies, true)

    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
    resetAuthInstance()
    const prodAuth = createAuth({
      secret: 'prod-secret-minimum-32-characters-long',
      baseURL: 'http://internal.arca.local',
    })
    const prodTrusted = prodAuth.options.trustedOrigins as string[]
    assert.ok(prodTrusted.includes('http://internal.arca.local'))
    assert.equal(prodTrusted.includes('http://localhost:3000'), false)
    assert.equal(prodTrusted.includes('http://127.0.0.1:3000'), false)
    assert.equal(prodAuth.options.advanced?.useSecureCookies, false)
  } finally {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv
    resetAuthInstance()
  }
})

test('Worker fetch handler applies hardened HTTP security headers and conditional HSTS', async () => {
  const handler = createWorkerHandler({
    async fetch() {
      return new Response('<html><body>ok</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    },
  })

  type WorkerFetch = NonNullable<typeof handler.fetch>
  type WorkerReq = Parameters<WorkerFetch>[0]
  type WorkerEnv = Parameters<WorkerFetch>[1]
  type WorkerCtx = Parameters<WorkerFetch>[2]

  assert.ok(handler.fetch)
  const httpsRes = await handler.fetch(
    new Request('https://arca.example.workers.dev/') as unknown as WorkerReq,
    {} as WorkerEnv,
    {} as WorkerCtx
  )
  assert.equal(httpsRes.status, 200)
  assert.equal(httpsRes.headers.get('X-Frame-Options'), 'DENY')
  assert.equal(httpsRes.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(httpsRes.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin')
  assert.equal(httpsRes.headers.get('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()')
  assert.equal(
    httpsRes.headers.get('Strict-Transport-Security'),
    'max-age=31536000; includeSubDomains'
  )

  const csp = httpsRes.headers.get('Content-Security-Policy') ?? ''
  assert.ok(csp.includes("default-src 'self'"))
  assert.ok(csp.includes('https://fonts.googleapis.com'))
  assert.ok(csp.includes('https://fonts.gstatic.com'))
  assert.ok(csp.includes("frame-ancestors 'none'"))
  assert.ok(csp.includes("base-uri 'self'"))
  assert.ok(csp.includes("form-action 'self'"))

  const httpRes = await handler.fetch(
    new Request('http://localhost:3000/') as unknown as WorkerReq,
    {} as WorkerEnv,
    {} as WorkerCtx
  )
  assert.equal(httpRes.headers.get('Strict-Transport-Security'), null)
  assert.equal(httpRes.headers.get('X-Frame-Options'), 'DENY')
  assert.ok((httpRes.headers.get('Content-Security-Policy') ?? '').includes("default-src 'self'"))
})
