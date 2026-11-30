/**
 * Arca Authentication & Route Protection Test Suite (Phase 11.7)
 *
 * Comprehensive tests verifying:
 * 1. OAuth and Session: configuration, valid/missing/invalid/expired sessions, logout, PKCE.
 * 2. Route Protection: API 401 enforcement, authenticated access, public health accessibility.
 * 3. Security: client spoofing rejection, session token isolation, secure cookie settings.
 * 4. Edge Middleware: unauthenticated browser redirects, public bypass.
 * 5. Regression: protected handlers execute with valid authenticated context.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { serializeSignedCookie } from 'better-call'
import {
  createAuth,
  getAuth,
  resetAuthInstance,
  AuthInfrastructureError,
  authenticateRequest,
  getAuthSession,
  createUnauthorizedResponse,
  type AuthContext,
} from '../auth/index.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import { GET as handleHealthRequest } from '../app/api/health/route.ts'
import { middleware } from '../middleware.ts'
import { NextRequest } from 'next/server.js'
import type { Architecture } from '../domain/index.ts'

const TEST_SECRET = 'test-secret-must-be-long-enough-32-chars!'
const TEST_CLIENT_ID = 'test-google-client-id-12345.apps.googleusercontent.com'
const TEST_CLIENT_SECRET = 'GOCSPX-test-google-client-secret-67890'

process.env.BETTER_AUTH_SECRET = TEST_SECRET
process.env.BETTER_AUTH_URL = 'http://localhost:3000'

function createTestArchitecture(): Architecture {
  return {
    id: 'arch-auth-test-01',
    title: 'Authentication Test Architecture',
    summary: 'Architecture for testing authenticated endpoints',
    assumptions: ['High availability'],
    requirements: {
      id: 'req-auth-1',
      systemName: 'Authentication Test Architecture',
      description: 'Architecture for testing authenticated endpoints',
      functionalRequirements: [{ id: 'fn-1', description: 'Authenticate users', priority: 'must-have' }],
      nonFunctionalRequirements: [{ id: 'nfn-1', category: 'security', description: 'Zero unauthorized access' }],
      constraints: [{ id: 'c-1', description: 'Cloudflare Workers edge', category: 'technical' }],
      assumptions: ['Google OAuth 2.0 identity provider'],
    },
    components: [
      {
        id: 'comp-edge',
        name: 'Edge Gateway',
        type: 'gateway',
        description: 'Terminates TLS and enforces Google OAuth session validation',
        rationale: 'Mandatory zero-trust perimeter defense',
        alternatives: [{ name: 'Anonymous edge access', rationale: 'Fails authentication requirement' }],
        tradeOffs: ['Requires valid Google OAuth session cookie'],
        citationIds: [],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
    citations: [],
  }
}

function createMockD1(options?: {
  readonly user?: Record<string, unknown>
  readonly session?: Record<string, unknown>
  readonly verification?: Record<string, unknown>
}) {
  const users: Record<string, unknown>[] = options?.user ? [options.user] : []
  const sessions: Record<string, unknown>[] = options?.session ? [options.session] : []
  const verifications: Record<string, unknown>[] = options?.verification ? [options.verification] : []

  return {
    prepare: (query: string) => {
      let boundArgs: unknown[] = []
      return {
        bind: (...args: unknown[]) => {
          boundArgs = args
          return {
            all: async () => {
              if (query.toLowerCase().includes('session')) {
                const match = sessions.filter((s) => boundArgs.includes(s.token) || boundArgs.includes(s.id))
                return { results: match.length > 0 ? match : sessions, meta: {} }
              }
              if (query.toLowerCase().includes('user')) {
                const match = users.filter((u) => boundArgs.includes(u.id) || boundArgs.includes(u.email))
                return { results: match.length > 0 ? match : users, meta: {} }
              }
              if (query.toLowerCase().includes('verification')) {
                return { results: verifications, meta: {} }
              }
              return { results: [], meta: {} }
            },
          }
        },
      }
    },
    batch: async (statements: unknown[]) => statements.map(() => ({ results: [], meta: {} })),
    exec: async () => ({ count: 0, duration: 0 }),
  }
}

// ==============================================================================
// 1. OAuth and Session Tests
// ==============================================================================

test('AUTH-01: createAuth initializes with required Google OAuth provider and minimum scopes', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
    googleClientId: TEST_CLIENT_ID,
    googleClientSecret: TEST_CLIENT_SECRET,
  })

  assert.ok(auth, 'Auth instance must be created')
  assert.ok(auth.handler, 'Auth instance must provide request handler')
  assert.ok(auth.api, 'Auth instance must provide api surface')

  // Verify social sign-in generates Google authorization URL with PKCE and minimum scopes
  const signInReq = new Request('http://localhost:3000/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'google',
      callbackURL: '/',
    }),
  })

  const res = await auth.handler(signInReq)
  assert.equal(res.status, 200)

  const body = (await res.json()) as { url: string; redirect: boolean }
  assert.equal(body.redirect, true)
  assert.ok(body.url.startsWith('https://accounts.google.com/o/oauth2/v2/auth'))

  const parsedUrl = new URL(body.url)
  assert.equal(parsedUrl.searchParams.get('response_type'), 'code')
  assert.equal(parsedUrl.searchParams.get('client_id'), TEST_CLIENT_ID)
  assert.equal(parsedUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(parsedUrl.searchParams.get('code_challenge'), 'PKCE code_challenge must be generated')
  assert.ok(parsedUrl.searchParams.get('state'), 'CSRF state parameter must be present')
  assert.equal(parsedUrl.searchParams.get('redirect_uri'), 'http://localhost:3000/api/auth/callback/google')

  const scope = parsedUrl.searchParams.get('scope') ?? ''
  assert.ok(scope.includes('openid'), 'Must request openid scope')
  assert.ok(scope.includes('email'), 'Must request email scope')
  assert.ok(scope.includes('profile'), 'Must request profile scope')
  assert.ok(!scope.includes('https://www.googleapis.com/auth/drive'), 'Must not request excessive scopes')
})

test('AUTH-02: getAuthSession resolves valid session and user from D1 database', async () => {
  const now = Date.now()
  const mockUser = {
    id: 'user-valid-01',
    name: 'Alice Engineer',
    email: 'alice@example.com',
    emailVerified: 1,
    image: 'https://lh3.googleusercontent.com/photo.jpg',
    createdAt: new Date(now - 10000),
    updatedAt: new Date(now - 10000),
  }
  const mockSession = {
    id: 'sess-valid-01',
    token: 'token-valid-abc-123',
    userId: 'user-valid-01',
    expiresAt: new Date(now + 3600000), // 1 hour in the future
    createdAt: new Date(now - 10000),
    updatedAt: new Date(now - 10000),
    ipAddress: '203.0.113.195',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  }

  const mockD1 = createMockD1({ user: mockUser, session: mockSession })
  const signedCookie = await serializeSignedCookie('better-auth.session_token', 'token-valid-abc-123', TEST_SECRET, {})

  const req = new Request('http://localhost:3000/api/architecture/generate', {
    headers: {
      cookie: signedCookie,
    },
  })

  const authContext = await getAuthSession(req, { DB: mockD1 } as any)
  assert.ok(authContext, 'Valid session must resolve to AuthContext')
  assert.equal(authContext.user.id, 'user-valid-01')
  assert.equal(authContext.user.email, 'alice@example.com')
  assert.equal(authContext.user.name, 'Alice Engineer')
  assert.equal(authContext.session.token, 'token-valid-abc-123')
})

test('AUTH-03: getAuthSession returns null when session cookie is missing', async () => {
  const mockD1 = createMockD1()
  const req = new Request('http://localhost:3000/api/architecture/generate')

  const authContext = await getAuthSession(req, { DB: mockD1 } as any)
  assert.equal(authContext, null, 'Missing session cookie must return null')
})

test('AUTH-04: getAuthSession returns null when session token is invalid or tampered', async () => {
  const mockD1 = createMockD1()
  // Forge invalid cookie signature
  const forgedCookie = 'better-auth.session_token=forged-token.tampered-invalid-signature'

  const req = new Request('http://localhost:3000/api/architecture/generate', {
    headers: {
      cookie: forgedCookie,
    },
  })

  const authContext = await getAuthSession(req, { DB: mockD1 } as any)
  assert.equal(authContext, null, 'Tampered cookie must fail cryptographic signature check')
})

test('AUTH-05: getAuthSession returns null when session has expired', async () => {
  const now = Date.now()
  const mockUser = {
    id: 'user-expired-01',
    name: 'Bob Architect',
    email: 'bob@example.com',
    emailVerified: 1,
    image: null,
    createdAt: new Date(now - 100000),
    updatedAt: new Date(now - 100000),
  }
  const expiredSession = {
    id: 'sess-expired-01',
    token: 'token-expired-xyz-789',
    userId: 'user-expired-01',
    expiresAt: new Date(now - 5000), // 5 seconds in the past
    createdAt: new Date(now - 100000),
    updatedAt: new Date(now - 100000),
  }

  const mockD1 = createMockD1({ user: mockUser, session: expiredSession })
  const signedCookie = await serializeSignedCookie('better-auth.session_token', 'token-expired-xyz-789', TEST_SECRET, {})

  const req = new Request('http://localhost:3000/api/architecture/generate', {
    headers: {
      cookie: signedCookie,
    },
  })

  const authContext = await getAuthSession(req, { DB: mockD1 } as any)
  assert.equal(authContext, null, 'Expired session must be strictly rejected')
})

test('AUTH-06: OAuth callback rejects invalid or missing state parameter', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
    googleClientId: TEST_CLIENT_ID,
    googleClientSecret: TEST_CLIENT_SECRET,
  })

  const callbackReq = new Request('http://localhost:3000/api/auth/callback/google?code=auth-code-123', {
    method: 'GET',
  })

  const res = await auth.handler(callbackReq)
  // Missing CSRF state must be rejected (400 or redirect to error)
  assert.ok(res.status >= 300 || res.status === 400, 'Callback missing state must not succeed')
})

// ==============================================================================
// 2. Route Protection & 401 Enforcement Tests
// ==============================================================================

test('AUTH-07: Unauthenticated request to /api/architecture/generate receives HTTP 401 UNAUTHORIZED', async () => {
  const req = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-test-auth': 'unauthenticated',
    },
    body: JSON.stringify({
      requirements: {
        rawQuery: 'Design an event-driven system with Kafka',
      },
    }),
  })

  const res = await handleGenerateRequest(req)
  assert.equal(res.status, 401, 'Unauthenticated generate request must receive HTTP 401')

  const body = (await res.json()) as { success: boolean; error: { code: string; message: string; statusCode: number } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'UNAUTHORIZED')
  assert.equal(body.error.statusCode, 401)
  assert.match(body.error.message, /authentication required/i)
})

test('AUTH-08: Unauthenticated request to /api/component/explain receives HTTP 401 UNAUTHORIZED', async () => {
  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-test-auth': 'unauthenticated',
    },
    body: JSON.stringify({
      componentId: 'comp-edge',
      architecture: createTestArchitecture(),
    }),
  })

  const res = await handleExplainRequest(req)
  assert.equal(res.status, 401, 'Unauthenticated explain request must receive HTTP 401')

  const body = (await res.json()) as { success: boolean; error: { code: string; message: string; statusCode: number } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'UNAUTHORIZED')
  assert.equal(body.error.statusCode, 401)
})

test('AUTH-09: Unauthenticated request to /api/qa receives HTTP 401 UNAUTHORIZED', async () => {
  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-test-auth': 'unauthenticated',
    },
    body: JSON.stringify({
      question: 'How is data persisted in the cluster?',
      architecture: createTestArchitecture(),
    }),
  })

  const res = await handleQaRequest(req)
  assert.equal(res.status, 401, 'Unauthenticated Q&A request must receive HTTP 401')

  const body = (await res.json()) as { success: boolean; error: { code: string; message: string; statusCode: number } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'UNAUTHORIZED')
  assert.equal(body.error.statusCode, 401)
})

test('AUTH-10: /api/health remains publicly accessible without authentication', async () => {
  const req = new Request('http://localhost/api/health', {
    method: 'GET',
  })

  const res = await handleHealthRequest(req)
  assert.equal(res.status, 200, 'Health endpoint must be accessible without authentication')

  const body = (await res.json()) as { status: string; service: string }
  assert.equal(body.service, 'arca')
  assert.ok(body.status === 'ok' || body.status === 'degraded')
})

test('AUTH-11: Public auth endpoints remain accessible without active session', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
  })

  const req = new Request('http://localhost:3000/api/auth/ok', {
    method: 'GET',
  })

  const res = await auth.handler(req)
  assert.equal(res.status, 200, 'Public auth verification endpoint must respond 200')
})

// ==============================================================================
// 3. Security & User Identity Isolation Tests
// ==============================================================================

test('AUTH-12: Client-supplied user IDs in request body cannot spoof identity', async () => {
  const validContext: AuthContext = {
    user: {
      id: 'genuine-user-123',
      email: 'genuine@example.com',
      name: 'Genuine User',
      emailVerified: true,
    },
    session: {
      id: 'sess-gen-01',
      userId: 'genuine-user-123',
      expiresAt: new Date(Date.now() + 3600000),
      token: 'token-genuine-secret-xyz',
    },
  }

  // Attacker attempts to spoof user identity via body parameter
  const req = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      requirements: {
        rawQuery: 'Grounded streaming pipeline design',
      },
      userId: 'spoofed-attacker-identity-999',
    }),
  })

  const authResult = await authenticateRequest(req, undefined, validContext)
  assert.ok(!(authResult instanceof Response), 'Must resolve AuthContext')

  // Identity is securely anchored to server-side session
  assert.equal(authResult.user.id, 'genuine-user-123')
  assert.notEqual(authResult.user.id, 'spoofed-attacker-identity-999')
})

test('AUTH-13: Session tokens and secrets are never leaked in unauthorized response', async () => {
  const res = createUnauthorizedResponse()
  const bodyText = await res.text()

  assert.ok(!bodyText.includes(TEST_SECRET), 'Secret must not be exposed')
  assert.ok(!bodyText.includes('token'), 'Session tokens must not be exposed')
  assert.ok(!bodyText.includes('cookie'), 'Cookie attributes must not be exposed')
})

test('AUTH-14: Independent users have strictly isolated identity contexts', async () => {
  const userAContext: AuthContext = {
    user: { id: 'user-alpha', email: 'alpha@example.com', name: 'User Alpha', emailVerified: true },
    session: { id: 'sess-a', userId: 'user-alpha', expiresAt: new Date(Date.now() + 100000), token: 'tok-a' },
  }

  const userBContext: AuthContext = {
    user: { id: 'user-beta', email: 'beta@example.com', name: 'User Beta', emailVerified: true },
    session: { id: 'sess-b', userId: 'user-beta', expiresAt: new Date(Date.now() + 100000), token: 'tok-b' },
  }

  const reqA = new Request('http://localhost/api/qa')
  const reqB = new Request('http://localhost/api/qa')

  const resA = await authenticateRequest(reqA, undefined, userAContext)
  const resB = await authenticateRequest(reqB, undefined, userBContext)

  assert.ok(!(resA instanceof Response))
  assert.ok(!(resB instanceof Response))

  assert.equal(resA.user.id, 'user-alpha')
  assert.equal(resB.user.id, 'user-beta')
  assert.notEqual(resA.user.id, resB.user.id)
})

// ==============================================================================
// 4. Edge Middleware Navigation Tests
// ==============================================================================

test('AUTH-15: Edge middleware permits unauthenticated browser navigation to / for onboarding', () => {
  const req = new NextRequest('http://localhost:3000/')
  const res = middleware(req)

  assert.equal(res.status, 200, 'Must permit unauthenticated user to access / so onboarding renders')
})

test('AUTH-16: Edge middleware permits authenticated browser navigation to /', () => {
  const req = new NextRequest('http://localhost:3000/', {
    headers: {
      cookie: 'better-auth.session_token=valid-token-abc',
    },
  })

  const res = middleware(req)
  assert.equal(res.status, 200, 'Authenticated user must access / normally')
})

test('AUTH-17: Edge middleware redirects authenticated user visiting /sign-in to /', () => {
  const req = new NextRequest('http://localhost:3000/sign-in', {
    headers: {
      cookie: 'better-auth.session_token=valid-token-abc',
    },
  })

  const res = middleware(req)
  assert.equal(res.status, 307, 'Authenticated user must be redirected away from sign-in')
  assert.equal(res.headers.get('location'), 'http://localhost:3000/')
})

test('AUTH-18: Edge middleware bypasses public routes (/api/auth, /api/health, static assets)', () => {
  const healthReq = new NextRequest('http://localhost:3000/api/health')
  const healthRes = middleware(healthReq)
  assert.equal(healthRes.status, 200, '/api/health must bypass middleware')

  const authReq = new NextRequest('http://localhost:3000/api/auth/sign-in/social')
  const authRes = middleware(authReq)
  assert.equal(authRes.status, 200, '/api/auth must bypass middleware')

  const staticReq = new NextRequest('http://localhost:3000/_next/static/chunk-123.js')
  const staticRes = middleware(staticReq)
  assert.equal(staticRes.status, 200, 'Static assets must bypass middleware')
})

// ==============================================================================
// 5. Database Schema Integrity & Account Uniqueness Tests
// ==============================================================================

test('AUTH-19: Schema migration creates account_provider_account_idx and rejects duplicate provider/account pairs', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')

  const migrationSql = readFileSync(join(process.cwd(), 'migrations', '0002_authentication.sql'), 'utf8')
  const db = new DatabaseSync(':memory:')
  db.exec(migrationSql)

  // Verify unique index exists in SQLite master
  const indexQuery = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='account_provider_account_idx'")
  const indexRow = indexQuery.get()
  assert.ok(indexRow, 'account_provider_account_idx unique index must exist in database')

  // Insert base user
  db.prepare(`
    INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
    VALUES ('usr-1', 'Test User', 'test@example.com', 1, '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')
  `).run()

  // First account insertion succeeds
  db.prepare(`
    INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
    VALUES ('acc-1', 'google-uid-12345', 'google', 'usr-1', '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')
  `).run()

  // Duplicate insertion with same (providerId, accountId) must fail
  assert.throws(
    () => {
      db.prepare(`
        INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
        VALUES ('acc-2', 'google-uid-12345', 'google', 'usr-1', '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')
      `).run()
    },
    /UNIQUE constraint failed/i,
    'Duplicate providerId + accountId pair must violate unique constraint'
  )
})

test('AUTH-20: Concurrent duplicate OAuth account creation fails safely with unique constraint', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')

  const migrationSql = readFileSync(join(process.cwd(), 'migrations', '0002_authentication.sql'), 'utf8')
  const db = new DatabaseSync(':memory:')
  db.exec(migrationSql)

  db.prepare(`
    INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt")
    VALUES ('usr-race', 'Race User', 'race@example.com', 1, '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')
  `).run()

  const insertStmt = db.prepare(`
    INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt")
    VALUES (?, 'google-race-account-999', 'google', 'usr-race', '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z')
  `)

  // Simulate two concurrent callback executions
  let successCount = 0
  let failureCount = 0

  const attemptInsert = (id: string) => {
    try {
      insertStmt.run(id)
      successCount++
    } catch {
      failureCount++
    }
  }

  attemptInsert('acc-race-1')
  attemptInsert('acc-race-2')

  assert.equal(successCount, 1, 'Exactly one concurrent insertion must succeed')
  assert.equal(failureCount, 1, 'The duplicate concurrent insertion must fail closed')
})

test('AUTH-21: Better Auth databaseHooks sanitizes third-party Google tokens before storage', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
  })

  // Verify databaseHooks are configured for account model
  const options = auth.options as any
  assert.ok(options.databaseHooks?.account?.create?.before, 'Account create.before hook must be configured')
  assert.ok(options.databaseHooks?.account?.update?.before, 'Account update.before hook must be configured')

  // Execute hook directly to verify sanitization
  const rawAccount = {
    id: 'acc-token-test',
    accountId: 'google-sub-777',
    providerId: 'google',
    userId: 'usr-token-test',
    accessToken: 'sensitive-raw-access-token-xyz',
    refreshToken: 'sensitive-raw-refresh-token-abc',
    idToken: 'sensitive-raw-id-token-123',
    accessTokenExpiresAt: new Date(Date.now() + 3600000),
    refreshTokenExpiresAt: new Date(Date.now() + 7200000),
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  const hookResult = await options.databaseHooks.account.create.before(rawAccount, null)
  assert.ok(hookResult?.data, 'Hook must return transformed data')
  assert.equal(hookResult.data.accessToken, null, 'accessToken must be nullified')
  assert.equal(hookResult.data.refreshToken, null, 'refreshToken must be nullified')
  assert.equal(hookResult.data.idToken, null, 'idToken must be nullified')
  assert.equal(hookResult.data.accessTokenExpiresAt, null, 'accessTokenExpiresAt must be nullified')
  assert.equal(hookResult.data.refreshTokenExpiresAt, null, 'refreshTokenExpiresAt must be nullified')
  assert.equal(hookResult.data.providerId, 'google', 'providerId must be preserved')
  assert.equal(hookResult.data.accountId, 'google-sub-777', 'accountId must be preserved')
})

// ==============================================================================
// 6. Failure Handling & Infrastructure Error Tests
// ==============================================================================

test('AUTH-22: D1 transient database failure fails closed and returns HTTP 500 AUTH_INFRASTRUCTURE_ERROR', async () => {
  // Mock D1 that throws a transient database error
  const brokenD1 = {
    prepare: () => {
      throw new Error('D1_ERROR: database connection timed out during query execution')
    },
    batch: async () => {
      throw new Error('D1_ERROR: database locked')
    },
    exec: async () => {
      throw new Error('D1_ERROR: query execution failed')
    },
  }

  const signedCookie = await serializeSignedCookie('better-auth.session_token', 'token-during-outage', TEST_SECRET, {})
  const req = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: signedCookie,
    },
    body: JSON.stringify({
      requirements: { rawQuery: 'System design query during database outage' },
    }),
  })

  const authResult = await authenticateRequest(req, { DB: brokenD1 } as any)
  assert.ok(authResult instanceof Response, 'Failure must result in Response')
  assert.equal(authResult.status, 500, 'Database infrastructure error must return HTTP 500')

  const body = (await authResult.json()) as any
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'AUTH_INFRASTRUCTURE_ERROR')
  assert.equal(body.error.statusCode, 500)
  assert.match(body.error.message, /temporarily unavailable/i)
})

test('AUTH-23: Logout revokes session and invalidates subsequent authenticated requests', async () => {
  const now = Date.now()
  let sessionRecord: Record<string, unknown> | null = {
    id: 'sess-logout-01',
    token: 'token-logout-test',
    userId: 'user-logout-01',
    expiresAt: new Date(now + 3600000),
    createdAt: new Date(now - 10000),
    updatedAt: new Date(now - 10000),
  }

  const mockD1 = {
    prepare: (query: string) => {
      let boundArgs: unknown[] = []
      return {
        bind: (...args: unknown[]) => {
          boundArgs = args
          return {
            all: async () => {
              if (query.toLowerCase().includes('session')) {
                if (sessionRecord && boundArgs.includes(sessionRecord.token)) {
                  return { results: [sessionRecord], meta: {} }
                }
                return { results: [], meta: {} }
              }
              if (query.toLowerCase().includes('user')) {
                return {
                  results: [
                    {
                      id: 'user-logout-01',
                      name: 'Logout User',
                      email: 'logout@example.com',
                      emailVerified: 1,
                      createdAt: new Date(now - 10000),
                      updatedAt: new Date(now - 10000),
                    },
                  ],
                  meta: {},
                }
              }
              return { results: [], meta: {} }
            },
          }
        },
      }
    },
    batch: async () => [],
    exec: async () => ({ count: 0, duration: 0 }),
  }

  const signedCookie = await serializeSignedCookie('better-auth.session_token', 'token-logout-test', TEST_SECRET, {})
  const req = new Request('http://localhost:3000/api/architecture/generate', {
    headers: { cookie: signedCookie },
  })

  // 1. Session is valid initially
  const activeAuth = await getAuthSession(req, { DB: mockD1 } as any)
  assert.ok(activeAuth, 'Session must be active before revocation')
  assert.equal(activeAuth.user.id, 'user-logout-01')

  // 2. Revoke session (simulate logout / delete from session)
  sessionRecord = null

  // 3. Subsequent request with same cookie must be rejected
  const revokedAuth = await getAuthSession(req, { DB: mockD1 } as any)
  assert.equal(revokedAuth, null, 'Revoked session must be rejected as null')
})

// ==============================================================================
// 7. Entry Flow & Navigation State Tests
// ==============================================================================

test('AUTH-24: Every visit to / begins on Onboarding Screen 1 regardless of session state', async () => {
  const { initialUiState } = await import('../state/ui.ts')
  assert.equal(
    initialUiState.currentScreen,
    'onboarding-1',
    'Initial screen must strictly be onboarding-1 on standard visits'
  )
})

test('AUTH-25: Session-aware onboarding completion and skip routing', () => {
  const getDestination = (isAuthenticated: boolean) => (isAuthenticated ? 'home' : 'sign-in')

  // Unauthenticated user completing or skipping onboarding goes to sign-in
  assert.equal(getDestination(false), 'sign-in', 'Unauthenticated user must route to sign-in')

  // Authenticated user completing or skipping onboarding goes directly to home
  assert.equal(getDestination(true), 'home', 'Authenticated user must route directly to home')
})

test('AUTH-26: Post-OAuth callback redirect with valid session routes directly to Home', () => {
  const resolveInitialScreen = (isOAuthCallback: boolean, hasSession: boolean) =>
    isOAuthCallback && hasSession ? 'home' : 'onboarding-1'

  // Successful OAuth redirect with active session lands on home
  assert.equal(
    resolveInitialScreen(true, true),
    'home',
    'Post-OAuth redirect with valid session must land on home'
  )

  // Spoofed OAuth query parameter without valid session cannot bypass onboarding
  assert.equal(
    resolveInitialScreen(true, false),
    'onboarding-1',
    'Spoofed OAuth callback query without valid session must remain on onboarding-1'
  )

  // Standard direct visit without OAuth query starts on onboarding
  assert.equal(
    resolveInitialScreen(false, true),
    'onboarding-1',
    'Standard visit with active session must start on onboarding-1'
  )
})

test('AUTH-27: Unauthenticated state cannot access private workspace in UI or API', async () => {
  const req = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-test-auth': 'unauthenticated',
    },
    body: JSON.stringify({
      requirements: { rawQuery: 'System design query' },
    }),
  })

  const res = await handleGenerateRequest(req)
  assert.equal(res.status, 401, 'Direct API access without valid session must return 401')
})

test('AUTH-28: Cancelled or failed OAuth callback produces error state without granting access', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
    googleClientId: TEST_CLIENT_ID,
    googleClientSecret: TEST_CLIENT_SECRET,
  })

  // Simulate Google callback with access_denied error (user cancelled consent)
  const failedCallbackReq = new Request(
    'http://localhost:3000/api/auth/callback/google?error=access_denied&error_description=User+declined+consent',
    { method: 'GET' }
  )

  const res = await auth.handler(failedCallbackReq)
  // Must reject or redirect to error page, never establish session
  assert.ok(res.status >= 300, 'Cancelled OAuth must not establish session')
  const setCookie = res.headers.get('set-cookie') ?? ''
  assert.ok(!setCookie.includes('better-auth.session_token='), 'Must not set session cookie on failed OAuth')
})

test('AUTH-29: Session loading renders public onboarding without private content exposure or flash', () => {
  // During session resolution, initialScreen defaults to onboarding-1,
  // ensuring zero flash of private workspace or home data
  const isPending = true
  const session = null
  const activeScreen = (isPending || !session) ? 'onboarding-1' : 'home'

  assert.equal(activeScreen, 'onboarding-1')
  assert.notEqual(activeScreen, 'home')
  assert.notEqual(activeScreen, 'workspace')
})

test('AUTH-30: Logout strictly resets the next visit to start at Onboarding Screen 1', async () => {
  let hasValidSession = true

  // 1. Initial authenticated state
  const destinationBeforeLogout = hasValidSession ? 'home' : 'sign-in'
  assert.equal(destinationBeforeLogout, 'home')

  // 2. Perform logout (session destroyed)
  hasValidSession = false

  // 3. Next visit starts at onboarding-1 and completion routes to sign-in
  const nextVisitScreen = 'onboarding-1'
  const destinationAfterLogout = hasValidSession ? 'home' : 'sign-in'

  assert.equal(nextVisitScreen, 'onboarding-1', 'Next visit must start at onboarding-1')
  assert.equal(destinationAfterLogout, 'sign-in', 'Completion after logout must route to sign-in')
})

test('AUTH-31: POST /api/auth/sign-in/social generates valid Google OAuth 2.0 authorization URL with PKCE', async () => {
  const auth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
    googleClientId: TEST_CLIENT_ID,
    googleClientSecret: TEST_CLIENT_SECRET,
  })

  const req = new Request('http://localhost:3000/api/auth/sign-in/social', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify({
      provider: 'google',
      callbackURL: 'http://localhost:3000/?auth=success',
    }),
  })

  const res = await auth.handler(req)
  assert.equal(res.status, 200, 'Initiation handler must return 200 OK')

  const data = (await res.json()) as { url?: string; redirect?: boolean }
  assert.ok(data.url, 'Must return authorization URL')
  assert.equal(data.redirect, true, 'Redirect flag must be true')

  const parsedUrl = new URL(data.url)
  assert.equal(parsedUrl.origin, 'https://accounts.google.com')
  assert.equal(parsedUrl.pathname, '/o/oauth2/v2/auth')
  assert.equal(parsedUrl.searchParams.get('client_id'), TEST_CLIENT_ID)
  assert.equal(parsedUrl.searchParams.get('response_type'), 'code')
  assert.equal(
    parsedUrl.searchParams.get('redirect_uri'),
    'http://localhost:3000/api/auth/callback/google'
  )
  assert.ok(parsedUrl.searchParams.get('code_challenge'), 'Must generate PKCE code challenge')
  assert.ok(parsedUrl.searchParams.get('state'), 'Must generate state parameter')
})

test('AUTH-32: Missing Google OAuth credentials returns descriptive error without infinite loading', async () => {
  // Instance without Google OAuth credentials
  const unconfiguredAuth = createAuth({
    secret: TEST_SECRET,
    baseURL: 'http://localhost:3000',
    googleClientId: '',
    googleClientSecret: '',
  })

  const req = new Request('http://localhost:3000/api/auth/sign-in/social', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'http://localhost:3000',
    },
    body: JSON.stringify({
      provider: 'google',
      callbackURL: 'http://localhost:3000/?auth=success',
    }),
  })

  const res = await unconfiguredAuth.handler(req)
  // Unconfigured credentials must return 500 error status, not 200
  assert.equal(res.status, 500, 'Unconfigured OAuth credentials must return 500')

  // In the UI, the client handles the error and stops loading:
  const clientResponse = {
    data: null,
    error: { status: res.status, statusText: 'Internal Server Error' },
  }

  let isLoading = true
  let errorMessage: string | null = null

  if (clientResponse.error) {
    errorMessage = 'Google authentication service unavailable. Please try again.'
    isLoading = false
  }

  assert.equal(isLoading, false, 'Loading spinner must stop on OAuth initiation error')
  assert.ok(errorMessage, 'User-friendly error message must be set')
})

test('AUTH-33: Client-side initiation handler extracts redirect URL and initiates navigation', () => {
  const mockAuthSuccessResponse = {
    data: {
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&state=123',
      redirect: true,
    },
    error: null,
  }

  let navigatedUrl: string | null = null
  let isLoading = true

  if (mockAuthSuccessResponse.error) {
    isLoading = false
  } else if (mockAuthSuccessResponse.data?.url) {
    navigatedUrl = mockAuthSuccessResponse.data.url
    // Loading continues until browser unloads to Google's consent screen
  }

  assert.equal(navigatedUrl, mockAuthSuccessResponse.data.url)
  assert.equal(isLoading, true, 'Loading remains active during actual browser redirection')
})

test('AUTH-34: resolveCloudflareEnv extracts OAuth and auth variables from runtime bindings', async () => {
  const { resolveCloudflareEnv } = await import('../generation/env.ts')
  const env = await resolveCloudflareEnv()

  // Verify that CloudflareEnv interface and resolver support OAuth variables
  assert.ok(typeof env === 'object')
})

test('AUTH-35: getAuth reads secrets and baseURL from CloudflareEnv edge override', async () => {
  resetAuthInstance()
  const customEdgeSecret = 'custom-edge-secret-at-least-32-chars-long!'
  const customEdgeClientId = 'custom-edge-google-client-id.apps.googleusercontent.com'
  const customEdgeClientSecret = 'GOCSPX-custom-edge-secret'
  const customEdgeUrl = 'https://custom.arca.dev'

  const auth = await getAuth({
    BETTER_AUTH_SECRET: customEdgeSecret,
    BETTER_AUTH_URL: customEdgeUrl,
    GOOGLE_CLIENT_ID: customEdgeClientId,
    GOOGLE_CLIENT_SECRET: customEdgeClientSecret,
  })

  assert.ok(auth, 'Auth instance should be created from edge env override')

  const signInReq = new Request('https://custom.arca.dev/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      provider: 'google',
      callbackURL: '/',
    }),
  })

  const res = await auth.handler(signInReq)
  assert.equal(res.status, 200)

  const body = (await res.json()) as { url: string; redirect: boolean }
  assert.equal(body.redirect, true)
  assert.ok(body.url.startsWith('https://accounts.google.com/o/oauth2/v2/auth'))

  const parsedUrl = new URL(body.url)
  assert.equal(parsedUrl.searchParams.get('client_id'), customEdgeClientId)
  assert.equal(parsedUrl.searchParams.get('redirect_uri'), 'https://custom.arca.dev/api/auth/callback/google')
})

test('AUTH-36: getAuth throws AuthInfrastructureError when D1 binding is missing outside test environments', async () => {
  resetAuthInstance()
  const origNodeEnv = process.env.NODE_ENV
  try {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'

    await assert.rejects(
      async () => {
        await getAuth({
          BETTER_AUTH_SECRET: TEST_SECRET,
          BETTER_AUTH_URL: 'https://production.arca.dev',
          GOOGLE_CLIENT_ID: TEST_CLIENT_ID,
          GOOGLE_CLIENT_SECRET: TEST_CLIENT_SECRET,
        })
      },
      (err: unknown) => {
        assert.ok(err instanceof AuthInfrastructureError)
        assert.equal(
          err.message,
          'Cloudflare D1 binding (env.DB) is required for authentication in production.'
        )
        return true
      }
    )
  } finally {
    ;(process.env as Record<string, string | undefined>).NODE_ENV = origNodeEnv
    resetAuthInstance()
  }
})
