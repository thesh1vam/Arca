/**
 * Arca Post-Deploy Production Smoke Test CLI Unit Tests
 *
 * Verifies:
 * 1. runProductionSmokeSuite() passes all checks with compliant mocked HTTP responses
 *    and sends CRON_SECRET without echoing it in check details.
 * 2. Detects fail-closed auth leaks (e.g. non-401 on protected routes).
 * 3. Detects OAuth redirect_uri mismatches (e.g. localhost leak instead of baseUrl).
 * 4. Redacts CRON_SECRET if a thrown network error happens to include it.
 * 5. parseSmokeArgs resolves --url, --url=, ARCA_SMOKE_URL, and default origin, and
 *    package.json declares "smoke:prod".
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  DEFAULT_SMOKE_URL,
  parseSmokeArgs,
  runProductionSmokeSuite,
} from '../scripts/smoke-test.ts'

function createCompliantMockFetch(
  baseUrl: string,
  cronSecret: string,
  overrides?: {
    qaStatus?: number
    oversizedQaStatus?: number
    oauthRedirectUri?: string
    cronAuthorizedError?: Error
    omitSecurityHeader?: string
  }
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = (init?.method ?? 'GET').toUpperCase()
    const headers = new Headers(init?.headers)

    if (url.pathname === '/api/health' && method === 'GET') {
      const responseHeaders = new Headers({
        'Cache-Control': 'no-store',
        'X-Request-Id': 'smoke-req-123',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      })
      if (overrides?.omitSecurityHeader) {
        responseHeaders.delete(overrides.omitSecurityHeader)
      }
      return Response.json(
        {
          status: 'ok',
          service: 'arca',
          timestamp: new Date().toISOString(),
          dependencies: { d1: 'available', vectorize: 'available', ai: 'available' },
        },
        {
          status: 200,
          headers: responseHeaders,
        }
      )
    }

    if (url.pathname === '/api/auth/get-session' && method === 'GET') {
      return new Response('null', {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      })
    }

    if (
      (url.pathname === '/api/architecture/generate' ||
        url.pathname === '/api/component/explain' ||
        url.pathname === '/api/qa') &&
      method === 'POST'
    ) {
      if (url.pathname === '/api/qa') {
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const isOversized = rawBody.length > 5000
        if (isOversized && overrides?.oversizedQaStatus !== undefined) {
          return Response.json(
            { success: false, error: { code: 'INTERNAL_ERROR' } },
            { status: overrides.oversizedQaStatus }
          )
        }
        if (!isOversized && overrides?.qaStatus !== undefined) {
          return Response.json(
            { success: overrides.qaStatus === 200, error: { code: 'INTERNAL_ERROR' } },
            { status: overrides.qaStatus }
          )
        }
      }
      return Response.json(
        {
          success: false,
          error: {
            code: 'UNAUTHORIZED',
            message: 'Authentication required. Please sign in with Google.',
            statusCode: 401,
          },
        },
        { status: 401 }
      )
    }

    if (url.pathname === '/api/cron/cleanup' && method === 'GET') {
      const authHeader = new Headers(init?.headers).get('authorization')
      if (authHeader !== `Bearer ${cronSecret}`) {
        return Response.json({ error: 'Unauthorized' }, { status: 401 })
      }
      return Response.json({
        status: 'ok',
        service: 'arca-cleanup-cron',
        diagnosticOnly: true,
        configured: true,
        timestamp: new Date().toISOString(),
      })
    }

    if (url.pathname === '/api/cron/cleanup' && method === 'POST') {
      const authHeader = headers.get('authorization')
      if (authHeader === `Bearer ${cronSecret}`) {
        if (overrides?.cronAuthorizedError) {
          throw overrides.cronAuthorizedError
        }
        return Response.json({
          success: true,
          prunedChunks: 0,
          timestamp: new Date().toISOString(),
          durationMs: 42,
        })
      }
      return Response.json(
        { success: false, error: 'Unauthorized: missing or invalid bearer token.' },
        { status: 401 }
      )
    }

    if (url.pathname === '/api/auth/sign-in/social' && method === 'POST') {
      const redirectUri =
        overrides?.oauthRedirectUri ?? `${baseUrl}/api/auth/callback/google`
      const oauthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth')
      oauthUrl.searchParams.set('client_id', 'google-client-123')
      oauthUrl.searchParams.set('redirect_uri', redirectUri)
      oauthUrl.searchParams.set('response_type', 'code')
      oauthUrl.searchParams.set('scope', 'openid email profile')
      oauthUrl.searchParams.set('state', 'mock-state-xyz')
      oauthUrl.searchParams.set('code_challenge', 'mock-pkce-challenge')
      return Response.json({ redirect: true, url: oauthUrl.toString() }, { status: 200 })
    }

    return new Response('Not Found', { status: 404 })
  }) as typeof fetch
}

test('runProductionSmokeSuite passes all checks with compliant mock responses and zero secret echo', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'smoke-test-super-secret-token-xyz'
  const result = await runProductionSmokeSuite({
    baseUrl,
    cronSecret: secret,
    fetchFn: createCompliantMockFetch(baseUrl, secret),
  })

  assert.equal(result.passed, true)
  assert.equal(result.baseUrl, baseUrl)
  assert.equal(result.checks.length, 12)
  assert.ok(result.checks.every((c) => c.passed))

  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(secret), false, 'Smoke suite output must never echo CRON_SECRET')
})

test('runProductionSmokeSuite detects 401 auth leak on protected endpoints', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'smoke-test-super-secret-token-xyz'
  const result = await runProductionSmokeSuite({
    baseUrl,
    cronSecret: secret,
    fetchFn: createCompliantMockFetch(baseUrl, secret, { qaStatus: 200 }),
  })

  assert.equal(result.passed, false)
  const failed = result.checks.filter((c) => !c.passed)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.name, 'POST /api/qa (unauthenticated)')
  assert.match(failed[0]?.detail ?? '', /Expected HTTP 401 UNAUTHORIZED, got 200/)
})

test('runProductionSmokeSuite detects Google OAuth redirect_uri mismatch', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'smoke-test-super-secret-token-xyz'
  const result = await runProductionSmokeSuite({
    baseUrl,
    cronSecret: secret,
    fetchFn: createCompliantMockFetch(baseUrl, secret, {
      oauthRedirectUri: 'http://localhost:3000/api/auth/callback/google',
    }),
  })

  assert.equal(result.passed, false)
  const failed = result.checks.filter((c) => !c.passed)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.name, 'POST /api/auth/sign-in/social')
  assert.match(failed[0]?.detail ?? '', /redirect_uri mismatch/)
})

test('runProductionSmokeSuite redacts CRON_SECRET if an exception message contains it', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'ultra-secret-cron-value-12345'
  const result = await runProductionSmokeSuite({
    baseUrl,
    cronSecret: secret,
    fetchFn: createCompliantMockFetch(baseUrl, secret, {
      cronAuthorizedError: new Error(`Request failed with header Bearer ${secret}`),
    }),
  })

  assert.equal(result.passed, false)
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(secret), false, 'Thrown error details must redact CRON_SECRET')
  assert.ok(serialized.includes('[REDACTED]'))
})

test('runProductionSmokeSuite detects missing edge HTTP security headers', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'smoke-test-super-secret-token-xyz'

  for (const headerName of [
    'Content-Security-Policy',
    'X-Frame-Options',
    'X-Content-Type-Options',
    'Strict-Transport-Security',
  ]) {
    const result = await runProductionSmokeSuite({
      baseUrl,
      cronSecret: secret,
      fetchFn: createCompliantMockFetch(baseUrl, secret, { omitSecurityHeader: headerName }),
    })

    assert.equal(result.passed, false, `Missing ${headerName} must fail smoke suite`)
    const failed = result.checks.filter((c) => !c.passed)
    assert.equal(failed.length, 1)
    assert.equal(failed[0]?.name, 'Edge HTTP security headers (GET /api/health)')
  }
})

test('runProductionSmokeSuite detects unhandled HTTP 500 on oversized QA payload', async () => {
  const baseUrl = 'https://arca.example.workers.dev'
  const secret = 'smoke-test-super-secret-token-xyz'
  const result = await runProductionSmokeSuite({
    baseUrl,
    cronSecret: secret,
    fetchFn: createCompliantMockFetch(baseUrl, secret, { oversizedQaStatus: 500 }),
  })

  assert.equal(result.passed, false)
  const failed = result.checks.filter((c) => !c.passed)
  assert.equal(failed.length, 1)
  assert.equal(failed[0]?.name, 'POST /api/qa (oversized payload fail-closed)')
})

test('parseSmokeArgs and package.json smoke:prod configuration', () => {
  const origSmokeUrl = process.env.ARCA_SMOKE_URL
  delete process.env.ARCA_SMOKE_URL

  try {
    assert.equal(parseSmokeArgs([]).baseUrl, DEFAULT_SMOKE_URL)
    assert.equal(
      parseSmokeArgs(['--url', 'https://custom.arca.dev/some/path']).baseUrl,
      'https://custom.arca.dev'
    )
    assert.equal(
      parseSmokeArgs(['--url=https://flag.arca.dev/']).baseUrl,
      'https://flag.arca.dev'
    )

    process.env.ARCA_SMOKE_URL = 'https://env.arca.dev/health'
    assert.equal(parseSmokeArgs([]).baseUrl, 'https://env.arca.dev')
  } finally {
    if (origSmokeUrl !== undefined) {
      process.env.ARCA_SMOKE_URL = origSmokeUrl
    } else {
      delete process.env.ARCA_SMOKE_URL
    }
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
  ) as { scripts?: Record<string, string> }
  assert.equal(
    pkg.scripts?.['smoke:prod'],
    'node --experimental-strip-types scripts/smoke-test.ts'
  )
})
