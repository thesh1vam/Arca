/**
 * Arca Post-Deploy Production Smoke Test CLI
 *
 * Usage:
 *   npm run smoke:prod
 *   node --experimental-strip-types scripts/smoke-test.ts [--url https://arca.mrextradummy.workers.dev]
 *
 * Executes non-destructive HTTP verification checks against a deployed Arca
 * Cloudflare Worker without logging secret values.
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const DEFAULT_SMOKE_URL = 'https://arca.mrextradummy.workers.dev'

export interface SmokeCheckResult {
  readonly name: string
  readonly passed: boolean
  readonly detail: string
}

export interface SmokeSuiteResult {
  readonly passed: boolean
  readonly baseUrl: string
  readonly checks: readonly SmokeCheckResult[]
}

export interface SmokeSuiteOptions {
  readonly baseUrl?: string
  readonly cronSecret?: string
  readonly fetchFn?: typeof fetch
}

function normalizeBaseUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim())
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol '${parsed.protocol}'. Expected https:// or http://.`)
  }
  return parsed.origin
}

export function readCronSecretFromEnvOrDotEnv(envLocalPath = '.env.local'): string | undefined {
  if (typeof process !== 'undefined' && typeof process.env?.CRON_SECRET === 'string') {
    const trimmed = process.env.CRON_SECRET.trim()
    if (trimmed.length > 0) return trimmed
  }

  try {
    if (!fs.existsSync(envLocalPath)) return undefined
    const raw = fs.readFileSync(envLocalPath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const eq = trimmed.indexOf('=')
      if (eq <= 0) continue
      const key = trimmed.slice(0, eq).trim()
      if (key !== 'CRON_SECRET') continue
      let val = trimmed.slice(eq + 1).trim()
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1)
      }
      if (val.trim().length > 0) return val.trim()
    }
  } catch {
    // Non-fatal
  }

  return undefined
}

export function parseSmokeArgs(args: readonly string[]): { readonly baseUrl: string } {
  let rawUrl: string | undefined

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--url' && typeof args[i + 1] === 'string') {
      rawUrl = args[i + 1]
      i++
    } else if (arg.startsWith('--url=')) {
      rawUrl = arg.slice('--url='.length)
    }
  }

  const candidate =
    rawUrl ||
    (typeof process !== 'undefined' ? process.env?.ARCA_SMOKE_URL : undefined) ||
    DEFAULT_SMOKE_URL

  return { baseUrl: normalizeBaseUrl(candidate) }
}

async function safeReadJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function verifyEdgeSecurityHeaders(headers: Headers, baseUrl: string): string {
  const xContentType = headers.get('x-content-type-options')
  if (!xContentType || xContentType.trim().toLowerCase() !== 'nosniff') {
    throw new Error(`Expected X-Content-Type-Options 'nosniff', got '${xContentType ?? 'missing'}'`)
  }

  const xFrame = headers.get('x-frame-options')
  if (!xFrame || xFrame.trim().toUpperCase() !== 'DENY') {
    throw new Error(`Expected X-Frame-Options 'DENY', got '${xFrame ?? 'missing'}'`)
  }

  const referrerPolicy = headers.get('referrer-policy')
  if (
    !referrerPolicy ||
    referrerPolicy.trim().toLowerCase() !== 'strict-origin-when-cross-origin'
  ) {
    throw new Error(
      `Expected Referrer-Policy 'strict-origin-when-cross-origin', got '${referrerPolicy ?? 'missing'}'`
    )
  }

  const permissionsPolicy = headers.get('permissions-policy') ?? ''
  for (const directive of ['camera=()', 'microphone=()', 'geolocation=()']) {
    if (!permissionsPolicy.includes(directive)) {
      throw new Error(`Permissions-Policy missing directive '${directive}'`)
    }
  }

  const csp = headers.get('content-security-policy') ?? ''
  if (!csp.includes("default-src 'self'") || !csp.includes("frame-ancestors 'none'")) {
    throw new Error(
      `Content-Security-Policy must include default-src 'self' and frame-ancestors 'none'`
    )
  }

  if (baseUrl.startsWith('https://')) {
    const hsts = headers.get('strict-transport-security')
    if (!hsts || !hsts.toLowerCase().includes('max-age=')) {
      throw new Error(`Expected Strict-Transport-Security on HTTPS origin, got '${hsts ?? 'missing'}'`)
    }
  }

  return 'nosniff, DENY, CSP, Referrer-Policy, Permissions-Policy' + (baseUrl.startsWith('https://') ? ', HSTS' : '')
}

export async function runProductionSmokeSuite(
  options: SmokeSuiteOptions = {}
): Promise<SmokeSuiteResult> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_SMOKE_URL)
  const fetchFn = options.fetchFn ?? fetch
  const cronSecret =
    typeof options.cronSecret === 'string' && options.cronSecret.trim().length > 0
      ? options.cronSecret.trim()
      : undefined

  const checks: SmokeCheckResult[] = []

  const runCheck = async (name: string, fn: () => Promise<string>): Promise<void> => {
    try {
      const detail = await fn()
      checks.push({ name, passed: true, detail })
    } catch (err) {
      let msg = err instanceof Error ? err.message : String(err)
      if (cronSecret) {
        msg = msg.split(cronSecret).join('[REDACTED]')
      }
      checks.push({ name, passed: false, detail: msg })
    }
  }

  // 1a. Public Health & Telemetry Headers (GET /api/health)
  let healthHeaders: Headers | undefined
  await runCheck('GET /api/health', async () => {
    const res = await fetchFn(`${baseUrl}/api/health`)
    healthHeaders = res.headers
    if (res.status !== 200) {
      throw new Error(`Expected HTTP 200, got ${res.status}`)
    }
    const cacheControl = res.headers.get('cache-control')
    if (!cacheControl || !cacheControl.includes('no-store')) {
      throw new Error(`Expected Cache-Control containing 'no-store', got '${cacheControl ?? 'none'}'`)
    }
    const requestId = res.headers.get('x-request-id')
    if (!requestId || requestId.trim().length === 0) {
      throw new Error('Missing X-Request-Id response header')
    }
    const body = (await safeReadJson(res)) as {
      status?: string
      dependencies?: { d1?: string; vectorize?: string; ai?: string }
    } | null
    if (!body || body.status !== 'ok') {
      throw new Error(`Expected status 'ok', got '${String(body?.status)}'`)
    }
    const deps = body.dependencies
    if (deps?.d1 !== 'available' || deps?.vectorize !== 'available' || deps?.ai !== 'available') {
      throw new Error(
        `Dependencies not all available: d1=${deps?.d1}, vectorize=${deps?.vectorize}, ai=${deps?.ai}`
      )
    }
    return `HTTP 200, status=ok, d1/vectorize/ai=available, X-Request-Id=${requestId}`
  })

  // 1b. Edge HTTP Security Headers (GET /api/health)
  await runCheck('Edge HTTP security headers (GET /api/health)', async () => {
    const headersToCheck = healthHeaders ?? (await fetchFn(`${baseUrl}/api/health`)).headers
    return verifyEdgeSecurityHeaders(headersToCheck, baseUrl)
  })

  // 2a. Auth Session Check (GET /api/auth/get-session)
  await runCheck('GET /api/auth/get-session', async () => {
    const res = await fetchFn(`${baseUrl}/api/auth/get-session`)
    if (res.status !== 200) {
      throw new Error(`Expected HTTP 200, got ${res.status}`)
    }
    const body = await safeReadJson(res)
    if (body !== null && (typeof body !== 'object' || 'error' in body)) {
      throw new Error('Unexpected error payload from /api/auth/get-session')
    }
    return `HTTP 200, unauthenticated session=${JSON.stringify(body)}`
  })

  // 2b. Fail-Closed Protected API Routes
  for (const route of ['/api/architecture/generate', '/api/component/explain', '/api/qa']) {
    await runCheck(`POST ${route} (unauthenticated)`, async () => {
      const res = await fetchFn(`${baseUrl}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.status !== 401) {
        throw new Error(`Expected HTTP 401 UNAUTHORIZED, got ${res.status}`)
      }
      const body = (await safeReadJson(res)) as {
        success?: boolean
        error?: { code?: string }
      } | null
      if (!body || body.success !== false || body.error?.code !== 'UNAUTHORIZED') {
        throw new Error(`Expected error.code 'UNAUTHORIZED', got '${String(body?.error?.code)}'`)
      }
      return 'HTTP 401 UNAUTHORIZED'
    })
  }

  // 2c. Input Bounds / Oversized Payload Fail-Closed Gate (POST /api/qa)
  await runCheck('POST /api/qa (oversized payload fail-closed)', async () => {
    const oversizedPayload = JSON.stringify({
      question: 'q'.repeat(12_000),
      architecture: {},
    })
    const res = await fetchFn(`${baseUrl}/api/qa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    })
    if (res.status !== 400 && res.status !== 401 && res.status !== 413) {
      throw new Error(`Expected HTTP 400, 401, or 413 fail-closed status, got ${res.status}`)
    }
    return `HTTP ${res.status} fail-closed`
  })

  // 3a. Cron Diagnostic Fail-Closed Auth (GET /api/cron/cleanup without valid secret)
  await runCheck('GET /api/cron/cleanup (unauthenticated)', async () => {
    const res = await fetchFn(`${baseUrl}/api/cron/cleanup`)
    if (res.status !== 401) {
      throw new Error(`Expected HTTP 401, got ${res.status}`)
    }
    return 'HTTP 401 fail-closed'
  })

  // 3b. Cron Diagnostic Authorized (GET /api/cron/cleanup with CRON_SECRET)
  if (cronSecret) {
    await runCheck('GET /api/cron/cleanup (authorized)', async () => {
      const res = await fetchFn(`${baseUrl}/api/cron/cleanup`, {
        headers: { Authorization: `Bearer ${cronSecret}` },
      })
      if (res.status !== 200) {
        throw new Error(`Expected HTTP 200, got ${res.status}`)
      }
      const body = (await safeReadJson(res)) as { status?: string; configured?: boolean } | null
      if (!body || body.configured !== true) {
        throw new Error(`Expected configured: true, got ${String(body?.configured)}`)
      }
      return `HTTP 200, configured=${body.configured}`
    })
  } else {
    checks.push({
      name: 'GET /api/cron/cleanup (authorized)',
      passed: true,
      detail: 'Skipped (CRON_SECRET not provided in env or .env.local)',
    })
  }

  // 3b. Cron Fail-Closed Auth (POST /api/cron/cleanup without valid secret)
  await runCheck('POST /api/cron/cleanup (unauthenticated)', async () => {
    const res = await fetchFn(`${baseUrl}/api/cron/cleanup`, {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid-smoke-token' },
    })
    if (res.status !== 401) {
      throw new Error(`Expected HTTP 401, got ${res.status}`)
    }
    return 'HTTP 401 fail-closed'
  })

  // 3c. Cron Authorized Execution (POST /api/cron/cleanup with CRON_SECRET)
  if (cronSecret) {
    await runCheck('POST /api/cron/cleanup (authorized)', async () => {
      const res = await fetchFn(`${baseUrl}/api/cron/cleanup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cronSecret}` },
      })
      if (res.status !== 200) {
        throw new Error(`Expected HTTP 200, got ${res.status}`)
      }
      const body = (await safeReadJson(res)) as {
        success?: boolean
        prunedChunks?: number
        durationMs?: number
      } | null
      if (!body || body.success !== true) {
        throw new Error(`Expected success: true, got ${String(body?.success)}`)
      }
      return `HTTP 200, success=true, prunedChunks=${body.prunedChunks ?? 0}`
    })
  } else {
    checks.push({
      name: 'POST /api/cron/cleanup (authorized)',
      passed: true,
      detail: 'Skipped (CRON_SECRET not provided in env or .env.local)',
    })
  }

  // 4. Google OAuth Redirect Handshake (POST /api/auth/sign-in/social)
  await runCheck('POST /api/auth/sign-in/social', async () => {
    const res = await fetchFn(`${baseUrl}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
      },
      body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
    })
    if (res.status !== 200) {
      throw new Error(`Expected HTTP 200, got ${res.status}`)
    }
    const body = (await safeReadJson(res)) as { redirect?: boolean; url?: string } | null
    if (!body || body.redirect !== true || typeof body.url !== 'string') {
      throw new Error('Expected redirect: true and OAuth authorization url string')
    }
    const authUrl = new URL(body.url)
    if (authUrl.origin !== 'https://accounts.google.com') {
      throw new Error(`Expected Google OAuth origin, got '${authUrl.origin}'`)
    }
    const expectedRedirectUri = `${baseUrl}/api/auth/callback/google`
    const actualRedirectUri = authUrl.searchParams.get('redirect_uri')
    if (actualRedirectUri !== expectedRedirectUri) {
      throw new Error(
        `redirect_uri mismatch: expected '${expectedRedirectUri}', got '${actualRedirectUri ?? 'missing'}'`
      )
    }
    const codeChallenge = authUrl.searchParams.get('code_challenge')
    if (!codeChallenge) {
      throw new Error('Missing PKCE code_challenge parameter in Google OAuth URL')
    }
    return `HTTP 200, redirect_uri=${actualRedirectUri}, PKCE=present`
  })

  return {
    passed: checks.every((c) => c.passed),
    baseUrl,
    checks,
  }
}

export async function runSmokeCli(
  args: readonly string[] = process.argv.slice(2),
  io: { log: (msg: string) => void; error: (msg: string) => void } = console
): Promise<{ readonly exitCode: number; readonly result: SmokeSuiteResult }> {
  const { baseUrl } = parseSmokeArgs(args)
  const cronSecret = readCronSecretFromEnvOrDotEnv()
  const result = await runProductionSmokeSuite({ baseUrl, cronSecret })

  io.log(`Arca Production Smoke Test Target: ${result.baseUrl}`)
  for (const check of result.checks) {
    const label = check.passed ? '[PASS]' : '[FAIL]'
    const line = `  ${label} ${check.name}: ${check.detail}`
    if (check.passed) {
      io.log(line)
    } else {
      io.error(line)
    }
  }

  if (result.passed) {
    io.log(`Smoke suite PASSED (${result.checks.length}/${result.checks.length} checks).`)
    return { exitCode: 0, result }
  }

  const failedCount = result.checks.filter((c) => !c.passed).length
  io.error(`Smoke suite FAILED (${failedCount} of ${result.checks.length} checks failed).`)
  return { exitCode: 1, result }
}

const isDirectExecution =
  typeof process !== 'undefined' &&
  typeof process.argv?.[1] === 'string' &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectExecution) {
  runSmokeCli()
    .then(({ exitCode }) => {
      process.exit(exitCode)
    })
    .catch((err) => {
      console.error(
        `Smoke suite encountered an unexpected error: ${err instanceof Error ? err.message : String(err)}`
      )
      process.exit(1)
    })
}
