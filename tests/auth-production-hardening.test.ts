/**
 * Arca Production Auth Secret & Dynamic Origin Hardening Tests (Stage 5 PR 1)
 *
 * Verifies:
 * 1. getAuthSession() and authenticateRequest() extract request.url origin and forward
 *    it to getAuth(), enabling HTTPS __Secure-better-auth.session_token validation when
 *    BETTER_AUTH_URL is unset behind Cloudflare Workers.
 * 2. getAuth() resolves baseURL to BETTER_AUTH_URL when set, and falls back to the
 *    incoming requestOrigin when BETTER_AUTH_URL is unset/blank.
 * 3. auth/index.ts refuses to use the hardcoded dev fallback secret and fails closed
 *    (throwing AuthInfrastructureError or returning HTTP 500 AUTH_INFRASTRUCTURE_ERROR)
 *    when NODE_ENV === 'production' or when env.DB is bound without a non-dev secret.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { serializeSignedCookie } from 'better-call'
import {
  authenticateRequest,
  AuthInfrastructureError,
  extractRequestOrigin,
  getAuth,
  getAuthSession,
  resetAuthInstance,
} from '../auth/index.ts'

const PROD_SECRET = 'prod-strong-auth-secret-32-bytes-minimum!'
const DEV_FALLBACK_SECRET = 'arca-production-authentication-secret-key-32-chars!'

function createAuthTestD1(sessionToken: string) {
  const db = new DatabaseSync(':memory:')
  const migrationSql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations', '0002_authentication.sql'),
    'utf8'
  )
  db.exec(migrationSql)

  const nowIso = new Date().toISOString()
  const futureIso = new Date(Date.now() + 3_600_000).toISOString()

  db.prepare(
    `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?);`
  ).run('user-prod-1', 'Prod User', 'prod@arca.dev', 1, nowIso, nowIso)

  db.prepare(
    `INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?);`
  ).run('sess-prod-1', futureIso, sessionToken, nowIso, nowIso, 'user-prod-1')

  const makeStatement = (query: string, params: readonly unknown[]) => ({
    bind(...nextParams: readonly unknown[]) {
      return makeStatement(query, nextParams)
    },
    async all() {
      const sqlParams = params as (string | number | null)[]
      const trimmed = query.trim().toUpperCase()
      const returnsRows = trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')
      if (returnsRows) {
        const rows = db.prepare(query).all(...sqlParams)
        return { results: rows, success: true, meta: { changes: 0, last_row_id: 0 } }
      }
      const res = db.prepare(query).run(...sqlParams)
      return {
        results: [],
        success: true,
        meta: { changes: Number(res.changes ?? 0), last_row_id: Number(res.lastInsertRowid ?? 0) },
      }
    },
    async first() {
      const sqlParams = params as (string | number | null)[]
      return db.prepare(query).get(...sqlParams) ?? null
    },
    async run() {
      const sqlParams = params as (string | number | null)[]
      const res = db.prepare(query).run(...sqlParams)
      return {
        results: [],
        success: true,
        meta: { changes: Number(res.changes ?? 0), last_row_id: Number(res.lastInsertRowid ?? 0) },
      }
    },
  })

  return {
    prepare(query: string) {
      return makeStatement(query, [])
    },
    async batch(statements: Array<{ all: () => Promise<unknown> }>) {
      return Promise.all(statements.map((s) => s.all()))
    },
    async exec(sql: string) {
      db.exec(sql)
      return { count: 0, duration: 0 }
    },
  }
}

test('extractRequestOrigin extracts origin from valid URLs and rejects invalid URLs', () => {
  assert.equal(
    extractRequestOrigin(new Request('https://edge.arca.workers.dev/api/qa?foo=bar')),
    'https://edge.arca.workers.dev'
  )
  assert.equal(
    extractRequestOrigin({ url: 'not-a-valid-url' } as Request),
    undefined
  )
})

test('getAuth resolves baseURL to requestOrigin when BETTER_AUTH_URL is unset and prefers BETTER_AUTH_URL when set', async () => {
  const origUrl = process.env.BETTER_AUTH_URL
  const origSecret = process.env.BETTER_AUTH_SECRET
  delete process.env.BETTER_AUTH_URL
  delete process.env.BETTER_AUTH_SECRET
  resetAuthInstance()

  try {
    const mockD1 = createAuthTestD1('tok-origin-1')

    // 1. Unset BETTER_AUTH_URL -> uses incoming requestOrigin for OAuth redirect_uri
    const dynamicAuth = await getAuth(
      {
        DB: mockD1,
        BETTER_AUTH_SECRET: PROD_SECRET,
        GOOGLE_CLIENT_ID: 'google-client-id',
        GOOGLE_CLIENT_SECRET: 'google-client-secret',
      },
      'https://arca-preview.workers.dev'
    )
    assert.equal(dynamicAuth.options.baseURL, 'https://arca-preview.workers.dev')

    const signInRes1 = await dynamicAuth.handler(
      new Request('https://arca-preview.workers.dev/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
      })
    )
    assert.equal(signInRes1.status, 200)
    const body1 = (await signInRes1.json()) as { url: string }
    assert.equal(
      new URL(body1.url).searchParams.get('redirect_uri'),
      'https://arca-preview.workers.dev/api/auth/callback/google'
    )

    // 2. Explicit BETTER_AUTH_URL -> takes precedence over requestOrigin
    const configuredAuth = await getAuth(
      {
        DB: mockD1,
        BETTER_AUTH_SECRET: PROD_SECRET,
        BETTER_AUTH_URL: 'https://arca.example.com',
        GOOGLE_CLIENT_ID: 'google-client-id',
        GOOGLE_CLIENT_SECRET: 'google-client-secret',
      },
      'https://arca-preview.workers.dev'
    )
    assert.equal(configuredAuth.options.baseURL, 'https://arca.example.com')

    const signInRes2 = await configuredAuth.handler(
      new Request('https://arca.example.com/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
      })
    )
    assert.equal(signInRes2.status, 200)
    const body2 = (await signInRes2.json()) as { url: string }
    assert.equal(
      new URL(body2.url).searchParams.get('redirect_uri'),
      'https://arca.example.com/api/auth/callback/google'
    )
  } finally {
    if (origUrl !== undefined) process.env.BETTER_AUTH_URL = origUrl
    else delete process.env.BETTER_AUTH_URL
    if (origSecret !== undefined) process.env.BETTER_AUTH_SECRET = origSecret
    else delete process.env.BETTER_AUTH_SECRET
    resetAuthInstance()
  }
})

test('getAuthSession and authenticateRequest forward HTTPS request origin so __Secure- cookies validate when BETTER_AUTH_URL is unset', async () => {
  const origUrl = process.env.BETTER_AUTH_URL
  const origSecret = process.env.BETTER_AUTH_SECRET
  delete process.env.BETTER_AUTH_URL
  delete process.env.BETTER_AUTH_SECRET
  resetAuthInstance()

  try {
    const token = 'https-edge-session-token-123'
    const mockD1 = createAuthTestD1(token)

    // __Secure-better-auth.session_token is ONLY accepted when Better Auth baseURL is HTTPS
    const secureCookie = await serializeSignedCookie(
      '__Secure-better-auth.session_token',
      token,
      PROD_SECRET,
      {}
    )

    const edgeReq = new Request('https://arca.workers.dev/api/qa', {
      method: 'POST',
      headers: { cookie: secureCookie },
    })

    const sessionCtx = await getAuthSession(edgeReq, {
      DB: mockD1,
      BETTER_AUTH_SECRET: PROD_SECRET,
    })
    assert.ok(sessionCtx, 'getAuthSession must forward HTTPS requestOrigin so __Secure- cookie resolves')
    assert.equal(sessionCtx.user.email, 'prod@arca.dev')

    const authCtx = await authenticateRequest(edgeReq, {
      DB: mockD1,
      BETTER_AUTH_SECRET: PROD_SECRET,
    })
    assert.ok(!(authCtx instanceof Response), 'authenticateRequest must succeed with forwarded HTTPS origin')
    assert.equal(authCtx.user.id, 'user-prod-1')
  } finally {
    if (origUrl !== undefined) process.env.BETTER_AUTH_URL = origUrl
    else delete process.env.BETTER_AUTH_URL
    if (origSecret !== undefined) process.env.BETTER_AUTH_SECRET = origSecret
    else delete process.env.BETTER_AUTH_SECRET
    resetAuthInstance()
  }
})

test('getAuth, getAuthSession, and authenticateRequest fail closed when BETTER_AUTH_SECRET is missing or dev-fallback in production or with DB binding', async () => {
  const origNodeEnv = process.env.NODE_ENV
  const origSecret = process.env.BETTER_AUTH_SECRET
  delete process.env.BETTER_AUTH_SECRET
  resetAuthInstance()

  try {
    const mockD1 = createAuthTestD1('unused-token')

    // 1. DB binding present without BETTER_AUTH_SECRET (even if NODE_ENV !== 'production') -> fails closed
    await assert.rejects(
      async () => {
        await getAuth({ DB: mockD1 })
      },
      (err: unknown) => err instanceof AuthInfrastructureError && /BETTER_AUTH_SECRET/i.test(err.message)
    )

    // 2. DB binding present with hardcoded dev fallback secret -> fails closed
    await assert.rejects(
      async () => {
        await getAuth({ DB: mockD1, BETTER_AUTH_SECRET: DEV_FALLBACK_SECRET })
      },
      (err: unknown) => err instanceof AuthInfrastructureError && /BETTER_AUTH_SECRET/i.test(err.message)
    )

    // 3. NODE_ENV === 'production' without BETTER_AUTH_SECRET -> getAuthSession throws, authenticateRequest returns 500
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'

    const prodReq = new Request('https://arca.workers.dev/api/architecture/generate', {
      method: 'POST',
    })

    await assert.rejects(
      async () => {
        await getAuthSession(prodReq, { DB: mockD1 })
      },
      (err: unknown) => err instanceof AuthInfrastructureError && /BETTER_AUTH_SECRET/i.test(err.message)
    )

    const authResponse = await authenticateRequest(prodReq, { DB: mockD1 })
    assert.ok(authResponse instanceof Response, 'authenticateRequest must fail closed with HTTP 500 Response')
    assert.equal(authResponse.status, 500)
    const body = (await authResponse.json()) as { success: boolean; error: { code: string } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'AUTH_INFRASTRUCTURE_ERROR')
  } finally {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv
    if (origSecret !== undefined) process.env.BETTER_AUTH_SECRET = origSecret
    else delete process.env.BETTER_AUTH_SECRET
    resetAuthInstance()
  }
})
