/**
 * Arca Pre-Deployment Environment & Secret Readiness Tests (Stage 5 PR 3)
 *
 * Verifies:
 * 1. validateProductionReadiness() passes with zero errors and warnings when all required
 *    secrets, HTTPS BETTER_AUTH_URL, and native Worker bindings (DB, VECTORIZE, AI, RATE_LIMITER)
 *    are configured.
 * 2. validateProductionReadiness() accepts REST fallback credentials and VECTOR_INDEX alias,
 *    and warns cleanly when RATE_LIMITER or native DB is absent.
 * 3. validateProductionReadiness() fails closed with exact missing/placeholder variable names
 *    and zero secret value leakage when CRON_SECRET, BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID,
 *    or GOOGLE_CLIENT_SECRET are missing, blank, or dev/placeholder strings.
 * 4. validateProductionReadiness() warns cleanly when BETTER_AUTH_URL is omitted, malformed,
 *    or non-HTTPS.
 * 5. scripts/check-env.ts exits 0 when ready and 1 when missing required configuration, and
 *    package.json declares "check:env".
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  PLACEHOLDER_D1_DATABASE_ID,
  validateProductionReadiness,
  type CloudflareEnv,
} from '../generation/env.ts'
import { runCheckEnvCli } from '../scripts/check-env.ts'

function createValidNativeEnv(overrides?: Partial<CloudflareEnv>): CloudflareEnv {
  return {
    CRON_SECRET: 'prod-cron-secret-value-99887766',
    BETTER_AUTH_SECRET: 'prod-better-auth-secret-minimum-32-chars!',
    GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: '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45',
    BETTER_AUTH_URL: 'https://arca.example.com',
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) },
    VECTORIZE: { query: async () => ({ count: 0, matches: [] }) },
    AI: { run: async () => ({ response: '{}' }) },
    RATE_LIMITER: { limit: async () => ({ success: true }) },
    ...overrides,
  }
}

test('validateProductionReadiness passes with zero errors and warnings when all native bindings and secrets are valid', () => {
  const report = validateProductionReadiness(createValidNativeEnv())
  assert.equal(report.ready, true)
  assert.deepEqual(report.errors, [])
  assert.deepEqual(report.warnings, [])
})

test('validateProductionReadiness supports VECTOR_INDEX alias and complete REST credentials', () => {
  // 1. VECTOR_INDEX alias without RATE_LIMITER -> ready: true, warns on RATE_LIMITER
  const aliasReport = validateProductionReadiness(
    createValidNativeEnv({
      VECTORIZE: undefined,
      VECTOR_INDEX: { query: async () => ({ count: 0, matches: [] }) },
      RATE_LIMITER: undefined,
    })
  )
  assert.equal(aliasReport.ready, true)
  assert.deepEqual(aliasReport.errors, [])
  assert.ok(aliasReport.warnings.some((w) => w.includes('RATE_LIMITER')))

  // 2. REST credentials fallback without native bindings -> ready: true with DB/RATE_LIMITER warnings
  const restReport = validateProductionReadiness({
    CRON_SECRET: 'prod-cron-secret-value-99887766',
    BETTER_AUTH_SECRET: 'prod-better-auth-secret-minimum-32-chars!',
    GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: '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45',
    BETTER_AUTH_URL: 'https://arca.example.com',
    CLOUDFLARE_ACCOUNT_ID: 'cf-account-id-real',
    CLOUDFLARE_API_TOKEN: 'cf-api-token-real',
    CLOUDFLARE_D1_DATABASE_ID: 'c83b8552-6a67-4e4d-aa1b-46bef29b13dc',
  })
  assert.equal(restReport.ready, true)
  assert.deepEqual(restReport.errors, [])
  assert.ok(restReport.warnings.some((w) => w.includes('DB')))
})

test('validateProductionReadiness fails with exact missing or placeholder variable names and never leaks secret values', () => {
  const secretToken = 'super-sensitive-token-do-not-echo-987654'
  const devSecret = 'dev-secret'
  const fallbackSecret = 'arca-production-authentication-secret-key-32-chars!'

  // 1. All required secrets missing + malformed bindings
  const missingReport = validateProductionReadiness({
    DB: {},
    VECTORIZE: {},
    AI: {},
  })
  assert.equal(missingReport.ready, false)
  for (const name of ['CRON_SECRET', 'BETTER_AUTH_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
    assert.ok(
      missingReport.errors.some((e) => e.includes(name)),
      `Expected errors to name missing variable ${name}`
    )
  }
  assert.ok(missingReport.errors.some((e) => e.includes('DB')))
  assert.ok(missingReport.errors.some((e) => e.includes('VECTORIZE')))
  assert.ok(missingReport.errors.some((e) => e.includes('AI')))

  // 2. Placeholder/dev secrets rejected without echoing values
  const placeholderReport = validateProductionReadiness(
    createValidNativeEnv({
      CRON_SECRET: devSecret,
      BETTER_AUTH_SECRET: fallbackSecret,
      GOOGLE_CLIENT_ID: 'placeholder',
      GOOGLE_CLIENT_SECRET: secretToken,
    })
  )
  assert.equal(placeholderReport.ready, false)
  assert.ok(placeholderReport.errors.some((e) => e.includes('CRON_SECRET')))
  assert.ok(placeholderReport.errors.some((e) => e.includes('BETTER_AUTH_SECRET')))
  assert.ok(placeholderReport.errors.some((e) => e.includes('GOOGLE_CLIENT_ID')))
  assert.equal(placeholderReport.errors.some((e) => e.includes('GOOGLE_CLIENT_SECRET')), false)

  const combined = [...placeholderReport.errors, ...placeholderReport.warnings].join('\n')
  assert.equal(combined.includes(devSecret), false, 'Must never echo secret values')
  assert.equal(combined.includes(fallbackSecret), false, 'Must never echo fallback secret values')
  assert.equal(combined.includes(secretToken), false, 'Must never echo valid secret values')

  // 3. Placeholder D1 database ID rejected in REST mode
  const badRestD1 = validateProductionReadiness({
    CRON_SECRET: 'prod-cron-secret-value-99887766',
    BETTER_AUTH_SECRET: 'prod-better-auth-secret-minimum-32-chars!',
    GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: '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45',
    BETTER_AUTH_URL: 'https://arca.example.com',
    CLOUDFLARE_ACCOUNT_ID: 'cf-account-id-real',
    CLOUDFLARE_API_TOKEN: 'cf-api-token-real',
    CLOUDFLARE_D1_DATABASE_ID: PLACEHOLDER_D1_DATABASE_ID,
  })
  assert.equal(badRestD1.ready, false)
  assert.ok(badRestD1.errors.some((e) => e.includes('CLOUDFLARE_D1_DATABASE_ID')))
})

test('validateProductionReadiness warns cleanly when BETTER_AUTH_URL is omitted, malformed, or non-https', () => {
  const omitted = validateProductionReadiness(
    createValidNativeEnv({ BETTER_AUTH_URL: undefined })
  )
  assert.equal(omitted.ready, true)
  assert.ok(omitted.warnings.some((w) => w.includes('BETTER_AUTH_URL')))

  const malformed = validateProductionReadiness(
    createValidNativeEnv({ BETTER_AUTH_URL: 'not-a-valid-url' })
  )
  assert.equal(malformed.ready, true)
  assert.ok(malformed.warnings.some((w) => w.includes('BETTER_AUTH_URL')))

  const insecureHttp = validateProductionReadiness(
    createValidNativeEnv({ BETTER_AUTH_URL: 'http://arca.example.com' })
  )
  assert.equal(insecureHttp.ready, true)
  assert.ok(insecureHttp.warnings.some((w) => w.includes('https://')))
})

test('scripts/check-env CLI exits 0 when ready, exits 1 when incomplete, and is registered in package.json', async () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
  ) as { scripts?: Record<string, string> }
  assert.equal(
    pkg.scripts?.['check:env'],
    'node --experimental-strip-types scripts/check-env.ts'
  )

  const logs: string[] = []
  const errors: string[] = []
  const passRes = await runCheckEnvCli(createValidNativeEnv(), {
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
  })
  assert.equal(passRes.exitCode, 0)
  assert.equal(errors.length, 0)
  assert.ok(logs.some((l) => l.includes('PASSED')))

  const failLogs: string[] = []
  const failErrors: string[] = []
  const failRes = await runCheckEnvCli(
    { CRON_SECRET: 'dev-secret' },
    {
      log: (m) => failLogs.push(m),
      error: (m) => failErrors.push(m),
    }
  )
  assert.equal(failRes.exitCode, 1)
  assert.ok(failErrors.some((e) => e.includes('CRON_SECRET')))
  assert.ok(failErrors.some((e) => e.includes('BETTER_AUTH_SECRET')))

  // Verify real subprocess invocation exits 1 with clean env (no secrets)
  const procFail = spawnSync(
    process.execPath,
    ['--experimental-strip-types', 'scripts/check-env.ts'],
    {
      env: { PATH: process.env.PATH, NODE_ENV: 'production', ARCA_TEST: 'true' },
      encoding: 'utf8',
    }
  )
  assert.equal(procFail.status, 1)
  assert.match(procFail.stderr, /CRON_SECRET/)
  assert.match(procFail.stderr, /BETTER_AUTH_SECRET/)

  // Verify real subprocess invocation exits 0 with complete REST + secret env
  const procPass = spawnSync(
    process.execPath,
    ['--experimental-strip-types', 'scripts/check-env.ts'],
    {
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        ARCA_TEST: 'true',
        CRON_SECRET: 'prod-cron-secret-value-99887766',
        BETTER_AUTH_SECRET: 'prod-better-auth-secret-minimum-32-chars!',
        GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: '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45',
        BETTER_AUTH_URL: 'https://arca.example.com',
        CLOUDFLARE_ACCOUNT_ID: 'cf-account-id-real',
        CLOUDFLARE_API_TOKEN: 'cf-api-token-real',
        CLOUDFLARE_D1_DATABASE_ID: 'c83b8552-6a67-4e4d-aa1b-46bef29b13dc',
      },
      encoding: 'utf8',
    }
  )
  assert.equal(procPass.status, 0)
  assert.match(procPass.stdout, /PASSED/)
})
