/**
 * Arca Health Endpoint Structural Binding Validator Tests (Stage 4 PR 2)
 *
 * Verifies:
 * 1. GET /api/health reports status: 'ok' and 'available' dependencies when callable
 *    D1 (.prepare), Vectorize (.query), and Workers AI (.run) bindings are provided.
 * 2. GET /api/health accepts VECTOR_INDEX alias when VECTORIZE is absent.
 * 3. GET /api/health rejects non-callable / malformed binding values ({}, strings,
 *    non-function properties) as 'unconfigured' and reports status: 'degraded'.
 * 4. GET /api/health preserves REST credential fallback and rejects placeholder D1 UUID.
 * 5. GET /api/health never exposes sensitive account IDs, API tokens, or database IDs
 *    in its response payload, HTTP headers, or structured log events.
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { handleHealthGet, type HealthResponse } from '../app/api/health/handler.ts'
import { setLogSink } from '../app/api/logger.ts'
import { PLACEHOLDER_D1_DATABASE_ID, type CloudflareEnv } from '../generation/env.ts'

test('GET /api/health reports ok when all bindings expose valid callable interfaces', async () => {
  const req = new Request('http://localhost/api/health')
  const env: CloudflareEnv = {
    DB: {
      prepare: () => ({
        bind: () => ({
          all: async () => ({ results: [], success: true }),
        }),
      }),
    },
    VECTORIZE: {
      query: async () => ({ count: 0, matches: [] }),
    },
    AI: {
      run: async () => ({ response: '{}' }),
    },
  }

  const res = await handleHealthGet(req, env)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')

  const body = (await res.json()) as HealthResponse
  assert.equal(body.status, 'ok')
  assert.equal(body.service, 'arca')
  assert.deepEqual(body.dependencies, {
    d1: 'available',
    vectorize: 'available',
    ai: 'available',
  })
})

test('GET /api/health accepts VECTOR_INDEX alias when VECTORIZE is absent', async () => {
  const req = new Request('http://localhost/api/health')
  const env: CloudflareEnv = {
    DB: {
      prepare: () => ({}),
    },
    VECTOR_INDEX: {
      query: async () => ({ count: 0, matches: [] }),
    },
    AI: {
      run: async () => ({}),
    },
  }

  const res = await handleHealthGet(req, env)
  assert.equal(res.status, 200)
  const body = (await res.json()) as HealthResponse
  assert.equal(body.status, 'ok')
  assert.deepEqual(body.dependencies, {
    d1: 'available',
    vectorize: 'available',
    ai: 'available',
  })
})

test('GET /api/health rejects malformed or non-callable binding objects and strings', async () => {
  const req = new Request('http://localhost/api/health')

  // Case 1: Empty objects must not pass truthiness checks
  const resEmpty = await handleHealthGet(req, {
    DB: {},
    VECTORIZE: {},
    AI: {},
  })
  assert.equal(resEmpty.status, 200)
  const bodyEmpty = (await resEmpty.json()) as HealthResponse
  assert.equal(bodyEmpty.status, 'degraded')
  assert.deepEqual(bodyEmpty.dependencies, {
    d1: 'unconfigured',
    vectorize: 'unconfigured',
    ai: 'unconfigured',
  })

  // Case 2: String values and objects with non-callable properties must be rejected
  const resInvalidProps = await handleHealthGet(req, {
    DB: 'd1-binding-string',
    VECTORIZE: { query: 'not-a-function' },
    AI: { run: 123 },
  } as unknown as CloudflareEnv)
  assert.equal(resInvalidProps.status, 200)
  const bodyInvalidProps = (await resInvalidProps.json()) as HealthResponse
  assert.equal(bodyInvalidProps.status, 'degraded')
  assert.deepEqual(bodyInvalidProps.dependencies, {
    d1: 'unconfigured',
    vectorize: 'unconfigured',
    ai: 'unconfigured',
  })

  // Case 3: Single malformed binding degrades overall status accurately
  const resPartial = await handleHealthGet(req, {
    DB: { prepare: () => ({}) },
    VECTORIZE: {},
    AI: { run: async () => ({}) },
  })
  assert.equal(resPartial.status, 200)
  const bodyPartial = (await resPartial.json()) as HealthResponse
  assert.equal(bodyPartial.status, 'degraded')
  assert.deepEqual(bodyPartial.dependencies, {
    d1: 'available',
    vectorize: 'unconfigured',
    ai: 'available',
  })
})

test('GET /api/health preserves REST credential fallback and rejects placeholder D1 database ID', async () => {
  const req = new Request('http://localhost/api/health')

  // Placeholder D1 ID must keep d1 unconfigured even with valid account/token
  const resPlaceholder = await handleHealthGet(req, {
    CLOUDFLARE_ACCOUNT_ID: 'acc-secret-123',
    CLOUDFLARE_API_TOKEN: 'tok-secret-xyz',
    CLOUDFLARE_D1_DATABASE_ID: PLACEHOLDER_D1_DATABASE_ID,
  })
  assert.equal(resPlaceholder.status, 200)
  const bodyPlaceholder = (await resPlaceholder.json()) as HealthResponse
  assert.equal(bodyPlaceholder.status, 'degraded')
  assert.deepEqual(bodyPlaceholder.dependencies, {
    d1: 'unconfigured',
    vectorize: 'available',
    ai: 'available',
  })

  // Real REST credentials must report all dependencies available
  const resValidRest = await handleHealthGet(req, {
    CLOUDFLARE_ACCOUNT_ID: 'acc-secret-123',
    CLOUDFLARE_API_TOKEN: 'tok-secret-xyz',
    CLOUDFLARE_D1_DATABASE_ID: 'c83b8552-6a67-4e4d-aa1b-46bef29b13dc',
  })
  assert.equal(resValidRest.status, 200)
  const bodyValidRest = (await resValidRest.json()) as HealthResponse
  assert.equal(bodyValidRest.status, 'ok')
  assert.deepEqual(bodyValidRest.dependencies, {
    d1: 'available',
    vectorize: 'available',
    ai: 'available',
  })
})

test('GET /api/health never leaks sensitive Cloudflare identifiers or secrets in response or logs', async () => {
  const loggedLines: string[] = []
  setLogSink((line) => loggedLines.push(line))

  const secretAccount = 'sensitive-account-998877'
  const secretToken = 'super-secret-cf-token-abc'
  const secretCron = 'cron-secret-value-xyz'
  const secretD1Id = '11223344-5566-7788-99aa-bbccddeeff00'

  try {
    const req = new Request('http://localhost/api/health')
    // Degraded configuration triggers structured log emission; verify zero leakage
    const res = await handleHealthGet(req, {
      CLOUDFLARE_ACCOUNT_ID: secretAccount,
      CLOUDFLARE_API_TOKEN: secretToken,
      CLOUDFLARE_D1_DATABASE_ID: PLACEHOLDER_D1_DATABASE_ID,
      CRON_SECRET: secretCron,
      BETTER_AUTH_SECRET: secretD1Id,
    })

    assert.equal(res.status, 200)
    const rawBody = await res.text()
    const serializedHeaders = JSON.stringify(Object.fromEntries(res.headers.entries()))
    const allLogs = loggedLines.join('\n')

    for (const sensitive of [secretAccount, secretToken, secretCron, secretD1Id]) {
      assert.equal(rawBody.includes(sensitive), false, 'Response body must not leak secrets')
      assert.equal(serializedHeaders.includes(sensitive), false, 'Headers must not leak secrets')
      assert.equal(allLogs.includes(sensitive), false, 'Structured logs must not leak secrets')
    }
    assert.ok(loggedLines.length === 1, 'Expected one degraded diagnostic structured log')
  } finally {
    setLogSink(null)
  }
})
