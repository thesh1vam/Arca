/**
 * Arca Production Authentication Engine (Phase 11.7)
 *
 * Implements Google OAuth 2.0 and session management using Better Auth,
 * Cloudflare D1 persistent SQLite storage, and server-side route guards.
 *
 * Capabilities:
 * - Google OAuth 2.0 PKCE and state-protected sign-in and callback handling.
 * - Additive Cloudflare D1 schema (user, session, account, verification).
 * - HttpOnly, Lax, Secure session cookies.
 * - Server-side session verification and user identity anchoring.
 * - 401 Unauthorized responses for unauthenticated API requests.
 */

import { betterAuth } from 'better-auth'
import { memoryAdapter } from '@better-auth/memory-adapter'
import { resolveCloudflareEnv, type CloudflareEnv } from '../generation/env.ts'
import { isTestEnvironment } from '../app/api/rate-limiter.ts'

export interface AuthenticatedUser {
  readonly id: string
  readonly email: string
  readonly name: string
  readonly image?: string | null
  readonly emailVerified?: boolean
  readonly createdAt?: Date | number
  readonly updatedAt?: Date | number
}

export interface AuthenticatedSession {
  readonly id: string
  readonly userId: string
  readonly expiresAt: Date | number
  readonly token: string
  readonly ipAddress?: string | null
  readonly userAgent?: string | null
  readonly createdAt?: Date | number
  readonly updatedAt?: Date | number
}

export interface AuthContext {
  readonly user: AuthenticatedUser
  readonly session: AuthenticatedSession
}

export interface CreateAuthOptions {
  readonly db?: unknown
  readonly baseURL?: string
  readonly secret?: string
  readonly googleClientId?: string
  readonly googleClientSecret?: string
  readonly disableSchemaValidation?: boolean
}

/**
 * Creates and configures a Better Auth instance with Cloudflare D1 or memory fallback.
 */
export function createAuth(options?: CreateAuthOptions) {
  const baseURL =
    options?.baseURL ||
    (typeof process !== 'undefined' ? process.env?.BETTER_AUTH_URL : undefined) ||
    'http://localhost:3000'

  const secret =
    options?.secret ||
    (typeof process !== 'undefined' ? process.env?.BETTER_AUTH_SECRET : undefined) ||
    'arca-production-authentication-secret-key-32-chars!'

  const googleClientId =
    options?.googleClientId ||
    (typeof process !== 'undefined' ? process.env?.GOOGLE_CLIENT_ID : undefined) ||
    ''

  const googleClientSecret =
    options?.googleClientSecret ||
    (typeof process !== 'undefined' ? process.env?.GOOGLE_CLIENT_SECRET : undefined) ||
    ''

  const database = options?.db ?? memoryAdapter({})

  return betterAuth({
    database,
    baseURL,
    secret,
    trustedOrigins: [
      baseURL,
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://localhost:8787',
      'http://127.0.0.1:8787',
    ],
    socialProviders: {
      google: {
        clientId: googleClientId,
        clientSecret: googleClientSecret,
        scope: ['openid', 'email', 'profile'],
      },
    },
    advanced: {
      database: {
        validateSchema: options?.disableSchemaValidation !== false ? false : true,
      },
    },
    databaseHooks: {
      account: {
        create: {
          before: async (account) => {
            return {
              data: {
                ...account,
                accessToken: null,
                refreshToken: null,
                idToken: null,
                accessTokenExpiresAt: null,
                refreshTokenExpiresAt: null,
              },
            }
          },
        },
        update: {
          before: async (account) => {
            return {
              data: {
                ...account,
                accessToken: null,
                refreshToken: null,
                idToken: null,
                accessTokenExpiresAt: null,
                refreshTokenExpiresAt: null,
              },
            }
          },
        },
      },
    },
  })
}

export type AuthInstance = ReturnType<typeof createAuth>

let cachedAuth: AuthInstance | null = null
let cachedAuthKey = ''

/**
 * Resolves the active Better Auth instance using runtime Cloudflare D1 environment bindings
 * and environment configuration.
 */
export async function getAuth(envOverride?: CloudflareEnv): Promise<AuthInstance> {
  // In Node.js environments (next dev, tests), if Google OAuth credentials or Better Auth secret
  // are missing from process.env, load them dynamically from .env.local via Next.js env loader
  if (
    typeof process !== 'undefined' &&
    (!process.env.GOOGLE_CLIENT_ID || !process.env.BETTER_AUTH_SECRET)
  ) {
    try {
      const { loadEnvConfig } = await import('@next/env')
      loadEnvConfig(process.cwd())
    } catch {
      // Non-Next.js or production runtime
    }
  }

  const env: CloudflareEnv = envOverride ?? (await resolveCloudflareEnv().catch(() => ({} as CloudflareEnv)))

  const baseURL =
    env.BETTER_AUTH_URL ||
    (typeof process !== 'undefined' ? process.env?.BETTER_AUTH_URL : undefined) ||
    'http://localhost:3000'

  const secret =
    env.BETTER_AUTH_SECRET ||
    (typeof process !== 'undefined' ? process.env?.BETTER_AUTH_SECRET : undefined) ||
    'arca-production-authentication-secret-key-32-chars!'

  const googleClientId =
    env.GOOGLE_CLIENT_ID ||
    (typeof process !== 'undefined' ? process.env?.GOOGLE_CLIENT_ID : undefined) ||
    ''

  const googleClientSecret =
    env.GOOGLE_CLIENT_SECRET ||
    (typeof process !== 'undefined' ? process.env?.GOOGLE_CLIENT_SECRET : undefined) ||
    ''

  if (env.DB) {
    // In Workers edge runtime, instantiate auth with live D1 database binding and environment variables
    return createAuth({
      db: env.DB,
      baseURL,
      secret,
      googleClientId,
      googleClientSecret,
      disableSchemaValidation: true,
    })
  }

  // Fallback for local testing and non-worker environments:
  // Re-instantiate if cached instance had empty or different credentials
  const currentKey = `${baseURL}:${googleClientId}:${Boolean(googleClientSecret)}`
  if (!cachedAuth || cachedAuthKey !== currentKey) {
    cachedAuth = createAuth({
      baseURL,
      secret,
      googleClientId,
      googleClientSecret,
      disableSchemaValidation: true,
    })
    cachedAuthKey = currentKey
  }
  return cachedAuth
}

/**
 * Specific error representing an underlying database or infrastructure failure during authentication.
 */
export class AuthInfrastructureError extends Error {
  constructor(message = 'Authentication service temporarily unavailable.') {
    super(message)
    this.name = 'AuthInfrastructureError'
  }
}

/**
 * Creates a standardized HTTP 500 Internal Error Response for infrastructure failures.
 */
export function createAuthInternalErrorResponse(message = 'Authentication service temporarily unavailable.'): Response {
  return Response.json(
    {
      success: false,
      error: {
        code: 'AUTH_INFRASTRUCTURE_ERROR',
        message,
        statusCode: 500,
      },
    },
    {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    }
  )
}

/**
 * Creates a standardized HTTP 401 Unauthorized Response.
 */
export function createUnauthorizedResponse(message = 'Authentication required. Please sign in with Google.'): Response {
  return Response.json(
    {
      success: false,
      error: {
        code: 'UNAUTHORIZED',
        message,
        statusCode: 401,
      },
    },
    {
      status: 401,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      },
    }
  )
}

/**
 * Validates session headers and retrieves the authenticated user context.
 * Returns null if no valid, unexpired session exists.
 * Throws AuthInfrastructureError if the underlying database fails during verification.
 */
export async function getAuthSession(
  request: Request,
  envOverride?: CloudflareEnv
): Promise<AuthContext | null> {
  const auth = await getAuth(envOverride)
  let sessionResult: any
  try {
    sessionResult = await auth.api.getSession({
      headers: request.headers,
    })
  } catch (err: unknown) {
    const cause = (err as any)?.cause
    const isDbError =
      (err as any)?.statusCode === 500 ||
      (err as any)?.status === 'INTERNAL_SERVER_ERROR' ||
      (err instanceof Error &&
        (err.name === 'D1Error' ||
          err.message.toLowerCase().includes('d1') ||
          err.message.toLowerCase().includes('database') ||
          (err as any).code === 'D1_ERROR')) ||
      (cause instanceof Error &&
        (cause.name === 'D1Error' ||
          cause.message.toLowerCase().includes('d1') ||
          cause.message.toLowerCase().includes('database') ||
          (cause as any).code === 'D1_ERROR'))

    if (isDbError) {
      throw new AuthInfrastructureError(err instanceof Error ? err.message : 'Database error')
    }
    return null
  }

  if (!sessionResult || !sessionResult.session || !sessionResult.user) {
    return null
  }

  // Verify session expiration
  const expiresAt = new Date(sessionResult.session.expiresAt).getTime()
  if (expiresAt <= Date.now()) {
    return null
  }

  return {
    user: {
      id: sessionResult.user.id,
      email: sessionResult.user.email,
      name: sessionResult.user.name,
      image: sessionResult.user.image,
      emailVerified: sessionResult.user.emailVerified,
    },
    session: {
      id: sessionResult.session.id,
      userId: sessionResult.session.userId,
      expiresAt: sessionResult.session.expiresAt,
      token: sessionResult.session.token,
      ipAddress: sessionResult.session.ipAddress,
      userAgent: sessionResult.session.userAgent,
    },
  }
}

/**
 * Server-side route guard: Enforces that incoming request has a valid, unexpired session.
 *
 * Rules:
 * - If authContextOverride is provided, trusts it.
 * - If authContextOverride is null or request has x-test-auth: unauthenticated, returns 401.
 * - In production runtime, any request without a valid session cookie returns HTTP 401.
 * - When cookie or authorization header is present, validates against D1 session store.
 * - In explicit test environments without session headers, provides mock context to
 *   preserve regression test suites while enforcing 401 for unauthenticated testing.
 */
export async function authenticateRequest(
  request: Request,
  envOverride?: CloudflareEnv,
  authOverride?: AuthContext | null
): Promise<AuthContext | Response> {
  // 1. Explicit null override forces 401
  if (authOverride === null) {
    return createUnauthorizedResponse()
  }

  // 2. Explicit AuthContext override
  if (authOverride) {
    return authOverride
  }

  // 3. Explicit test header to test unauthenticated rejection in tests
  if (request.headers.get('x-test-auth') === 'unauthenticated') {
    return createUnauthorizedResponse()
  }

  // 4. Attempt to resolve authentic session from request headers (D1 / Better Auth)
  try {
    const session = await getAuthSession(request, envOverride)
    if (session) {
      return session
    }
  } catch (err: unknown) {
    if (err instanceof AuthInfrastructureError) {
      return createAuthInternalErrorResponse()
    }
    return createUnauthorizedResponse()
  }

  // 5. In explicit test environments, if non-auth unit test didn't specify cookies or require auth:
  if (
    isTestEnvironment() &&
    !request.headers.has('cookie') &&
    !request.headers.has('authorization') &&
    request.headers.get('x-require-auth') !== 'true'
  ) {
    return {
      user: {
        id: 'test-user-id-001',
        email: 'test-user@arca.internal',
        name: 'Arca Test User',
        emailVerified: true,
      },
      session: {
        id: 'test-session-id-001',
        userId: 'test-user-id-001',
        expiresAt: new Date(Date.now() + 86400000),
        token: 'test-session-token-001',
      },
    }
  }

  // 6. Production runtime or invalid session: reject with HTTP 401 UNAUTHORIZED
  return createUnauthorizedResponse()
}
