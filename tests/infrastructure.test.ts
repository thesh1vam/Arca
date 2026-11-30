/**
 * Arca Infrastructure & Binding Resolution Tests
 *
 * Validates the runtime configuration and binding-resolution rules for:
 * - Cloudflare Workers runtime (native AI, Vectorize, and D1 bindings)
 * - Local Node.js development (server-side REST credential fallback)
 * - Actionable, controlled SERVICE_UNAVAILABLE diagnostics when bindings are missing
 * - Compatible resolution across architecture generation and component explanation
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createInfrastructureProviders,
  GenerationProviderError,
  getProcessEnvFallback,
  inspectBindings,
  isValidVectorizeIndex,
  resolveCloudflareEnv,
} from '../generation/index.ts'
import type { CloudflareEnv } from '../generation/index.ts'

test('resolveCloudflareEnv merges process.env credentials in Node.js runtime', async () => {
  const origEnv = { ...process.env }
  try {
    process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account-id'
    process.env.CLOUDFLARE_API_TOKEN = 'test-api-token'
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'test-d1-id'
    process.env.CLOUDFLARE_VECTORIZE_INDEX_NAME = 'test-vectorize-index'

    const env = await resolveCloudflareEnv()

    assert.equal(env.CLOUDFLARE_ACCOUNT_ID, 'test-account-id')
    assert.equal(env.CLOUDFLARE_API_TOKEN, 'test-api-token')
    assert.equal(env.CLOUDFLARE_D1_DATABASE_ID, 'test-d1-id')
    assert.equal(env.CLOUDFLARE_VECTORIZE_INDEX_NAME, 'test-vectorize-index')
  } finally {
    process.env = origEnv
  }
})

test('createInfrastructureProviders resolves native bindings in Worker runtime', () => {
  const mockAiBinding = {
    run: async () => ({ shape: [1, 768], data: [new Array(768).fill(0.1)] }),
  }
  const mockVectorizeBinding = {
    query: async () => ({ count: 0, matches: [] }),
  }
  const mockDbBinding = {
    prepare: () => ({
      bind: () => ({
        all: async () => ({ results: [], success: true }),
      }),
    }),
  }

  const env: CloudflareEnv = {
    AI: mockAiBinding,
    VECTORIZE: mockVectorizeBinding,
    DB: mockDbBinding,
  }

  const providers = createInfrastructureProviders(env)

  assert.ok(providers.embeddingProvider)
  assert.ok(providers.vectorSearchProvider)
  assert.ok(providers.hydrationProvider)
  assert.ok(providers.generationProvider)
  assert.ok(providers.retriever)
})

test('createInfrastructureProviders resolves explicit credentials in Node.js runtime', () => {
  const env: CloudflareEnv = {
    CLOUDFLARE_ACCOUNT_ID: 'acc-12345',
    CLOUDFLARE_API_TOKEN: 'tok-abcde',
    CLOUDFLARE_D1_DATABASE_ID: 'd1-uuid',
    CLOUDFLARE_VECTORIZE_INDEX_NAME: 'arca-knowledge-base',
  }

  const providers = createInfrastructureProviders(env)

  assert.ok(providers.embeddingProvider)
  assert.ok(providers.vectorSearchProvider)
  assert.ok(providers.hydrationProvider)
  assert.ok(providers.generationProvider)
  assert.ok(providers.retriever)
})

test('createInfrastructureProviders throws actionable SERVICE_UNAVAILABLE when AI binding/credentials are missing', () => {
  const env: CloudflareEnv = {
    VECTORIZE: {},
    DB: { prepare: () => ({ bind: () => ({ all: async () => ({}) }) }) },
  }

  assert.throws(
    () => {
      createInfrastructureProviders(env)
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('Workers AI embedding provider not configured'))
      assert.ok(err.message.includes('wrangler.jsonc'))
      assert.ok(err.message.includes('CLOUDFLARE_API_TOKEN'))
      return true
    }
  )
})

test('createInfrastructureProviders throws actionable SERVICE_UNAVAILABLE when Vectorize binding/credentials are missing', () => {
  const mockAiBinding = { run: async () => [] }
  const mockDbBinding = { prepare: () => ({ bind: () => ({ all: async () => ({}) }) }) }

  const env: CloudflareEnv = {
    AI: mockAiBinding,
    DB: mockDbBinding,
  }

  assert.throws(
    () => {
      createInfrastructureProviders(env)
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('Vectorize provider not configured'))
      assert.ok(err.message.includes('VECTORIZE'))
      return true
    }
  )
})

test('createInfrastructureProviders throws actionable SERVICE_UNAVAILABLE when D1 binding/credentials are missing', () => {
  const mockAiBinding = { run: async () => [] }
  const mockVectorizeBinding = { query: async () => ({ count: 0, matches: [] }) }

  const env: CloudflareEnv = {
    AI: mockAiBinding,
    VECTORIZE: mockVectorizeBinding,
  }

  assert.throws(
    () => {
      createInfrastructureProviders(env)
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('D1 hydration provider not configured'))
      assert.ok(err.message.includes('DB'))
      return true
    }
  )
})

test('createInfrastructureProviders throws when env is undefined', () => {
  assert.throws(
    () => {
      createInfrastructureProviders(undefined)
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('Cloudflare infrastructure environment is not configured'))
      return true
    }
  )
})

test('createInfrastructureProviders throws actionable error when D1 ID is the placeholder UUID', () => {
  const env: CloudflareEnv = {
    CLOUDFLARE_ACCOUNT_ID: 'acc-12345',
    CLOUDFLARE_API_TOKEN: 'tok-abcde',
    CLOUDFLARE_D1_DATABASE_ID: '00000000-0000-0000-0000-000000000000',
  }

  assert.throws(
    () => {
      createInfrastructureProviders(env)
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('00000000-0000-0000-0000-000000000000'))
      assert.ok(err.message.includes('npx wrangler d1 create arca-knowledge-db'))
      return true
    }
  )
})

test('createInfrastructureProviders defaults vectorize index to arca-knowledge-base when omitted', () => {
  const env: CloudflareEnv = {
    CLOUDFLARE_ACCOUNT_ID: 'acc-12345',
    CLOUDFLARE_API_TOKEN: 'tok-abcde',
    CLOUDFLARE_D1_DATABASE_ID: 'd1-real-uuid',
  }

  const providers = createInfrastructureProviders(env)
  assert.ok(providers.vectorSearchProvider)
})

test('wrangler.jsonc configures VECTORIZE binding with remote: true for preview compatibility', async () => {
  const fs = await import('node:fs')
  const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
  // Strip json comments if any and parse
  const sanitized = content.replace(/\/\/.*$/gm, '')
  const config = JSON.parse(sanitized)

  assert.ok(Array.isArray(config.vectorize), 'vectorize must be an array')
  const vectorizeBinding = config.vectorize.find(
    (b: { binding: string }) => b.binding === 'VECTORIZE'
  )
  assert.ok(vectorizeBinding, 'VECTORIZE binding must be defined')
  assert.equal(vectorizeBinding.index_name, 'arca-knowledge-base')
  assert.equal(vectorizeBinding.remote, true, 'VECTORIZE binding must have remote: true for preview execution')
})

test('wrangler.jsonc configures d1_databases binding with real database_id and remote: true', async () => {
  const fs = await import('node:fs')
  const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
  const sanitized = content.replace(/\/\/.*$/gm, '')
  const config = JSON.parse(sanitized)

  assert.ok(Array.isArray(config.d1_databases), 'd1_databases must be an array')
  const d1Binding = config.d1_databases.find(
    (b: { binding: string }) => b.binding === 'DB'
  )
  assert.ok(d1Binding, 'DB binding must be defined')
  assert.equal(d1Binding.database_name, 'arca-knowledge-db')
  assert.notEqual(d1Binding.database_id, '00000000-0000-0000-0000-000000000000', 'DB binding must not be placeholder UUID')
  assert.equal(d1Binding.database_id, 'c83b8552-6a67-4e4d-aa1b-46bef29b13dc')
  assert.equal(d1Binding.remote, true, 'DB binding must have remote: true for preview execution')
})

test('wrangler.jsonc declares RATE_LIMITER binding matching CloudflareEnv and worker types', async () => {
  const fs = await import('node:fs')
  const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
  const sanitized = content.replace(/\/\/.*$/gm, '')
  const config = JSON.parse(sanitized)

  assert.ok(Array.isArray(config.ratelimits), 'ratelimits must be an array')
  const rl = config.ratelimits.find((r: { name: string }) => r.name === 'RATE_LIMITER')
  assert.ok(rl, 'RATE_LIMITER binding must be declared in wrangler.jsonc')
  assert.equal(rl.simple.limit, 25)
  assert.equal(rl.simple.period, 60)

  // Verify CloudflareEnv interface typing accommodates RATE_LIMITER
  const env: CloudflareEnv = {
    RATE_LIMITER: { limit: async () => ({ success: true }) },
  }
  assert.ok(env.RATE_LIMITER)
})

test('resolveCloudflareEnv extracts real D1 database_id from wrangler.jsonc when env var is unset', async () => {
  const origEnv = { ...process.env }
  try {
    delete process.env.CLOUDFLARE_D1_DATABASE_ID
    const env = await resolveCloudflareEnv()
    assert.equal(env.CLOUDFLARE_D1_DATABASE_ID, 'c83b8552-6a67-4e4d-aa1b-46bef29b13dc')
  } finally {
    process.env = origEnv
  }
})

test('resolveCloudflareEnv normalizes env.VECTORIZE to env.VECTOR_INDEX', async () => {
  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
  }
  const env = await resolveCloudflareEnv({ VECTORIZE: mockVectorize })
  assert.equal(env.VECTORIZE, mockVectorize)
  assert.equal(env.VECTOR_INDEX, mockVectorize)
})

test('resolveCloudflareEnv normalizes env.VECTOR_INDEX to env.VECTORIZE', async () => {
  const mockVectorIndex = {
    query: async () => ({ count: 0, matches: [] }),
  }
  const env = await resolveCloudflareEnv({ VECTOR_INDEX: mockVectorIndex })
  assert.equal(env.VECTOR_INDEX, mockVectorIndex)
  assert.equal(env.VECTORIZE, mockVectorIndex)
})

test('inspectBindings reports hasVectorize when only VECTOR_INDEX is present', () => {
  const mockVectorIndex = {
    query: async () => ({ count: 0, matches: [] }),
  }
  assert.ok(isValidVectorizeIndex(mockVectorIndex))
  const diagnostics = inspectBindings({ VECTOR_INDEX: mockVectorIndex })
  assert.equal(diagnostics.hasVectorize, true)
})

test('getProcessEnvFallback captures CRON_SECRET, BETTER_AUTH, and Vectorize candidates', () => {
  const origEnv = { ...process.env }
  try {
    process.env.CRON_SECRET = 'cron-secret-123'
    process.env.BETTER_AUTH_SECRET = 'auth-secret-123'
    process.env.BETTER_AUTH_URL = 'http://edge.arca.internal'
    process.env.GOOGLE_CLIENT_ID = 'google-client-id-123'
    process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret-123'
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'd1-id-123'

    const fallback = getProcessEnvFallback()
    assert.equal(fallback.CRON_SECRET, 'cron-secret-123')
    assert.equal(fallback.BETTER_AUTH_SECRET, 'auth-secret-123')
    assert.equal(fallback.BETTER_AUTH_URL, 'http://edge.arca.internal')
    assert.equal(fallback.GOOGLE_CLIENT_ID, 'google-client-id-123')
    assert.equal(fallback.GOOGLE_CLIENT_SECRET, 'google-client-secret-123')
    assert.equal(fallback.CLOUDFLARE_D1_DATABASE_ID, 'd1-id-123')
  } finally {
    process.env = origEnv
  }
})

test('createInfrastructureProviders wires native bindings when both native bindings and REST credentials are supplied', () => {
  const mockAiBinding = {
    run: async () => ({ shape: [1, 768], data: [new Array(768).fill(0.1)] }),
  }
  const mockVectorizeBinding = {
    query: async () => ({ count: 0, matches: [] }),
  }
  const mockDbBinding = {
    prepare: () => ({
      bind: () => ({
        all: async () => ({ results: [], success: true }),
      }),
    }),
  }

  const env: CloudflareEnv = {
    AI: mockAiBinding,
    VECTORIZE: mockVectorizeBinding,
    DB: mockDbBinding,
    CLOUDFLARE_ACCOUNT_ID: 'acc-should-be-ignored-in-favor-of-native',
    CLOUDFLARE_API_TOKEN: 'tok-should-be-ignored-in-favor-of-native',
    CLOUDFLARE_D1_DATABASE_ID: 'd1-should-be-ignored',
    CLOUDFLARE_VECTORIZE_INDEX_NAME: 'arca-should-be-ignored',
  }

  const providers = createInfrastructureProviders(env)

  // Verify vector search provider selected native binding
  const vectorConfig = (providers.vectorSearchProvider as unknown as { config: Record<string, unknown> }).config
  assert.ok('binding' in vectorConfig, 'vectorSearchProvider must configure native binding')
  assert.equal(vectorConfig.binding, mockVectorizeBinding)
  assert.equal('accountId' in vectorConfig, false, 'vectorSearchProvider must not configure REST credentials')

  // Verify hydration provider selected native binding
  const hydrationConfig = (providers.hydrationProvider as unknown as { config: Record<string, unknown> }).config
  assert.ok('binding' in hydrationConfig, 'hydrationProvider must configure native binding')
  assert.equal(hydrationConfig.binding, mockDbBinding)
  assert.equal('accountId' in hydrationConfig, false, 'hydrationProvider must not configure REST credentials')

  // Verify embedding provider selected native binding
  const embeddingInstance = providers.embeddingProvider as unknown as { binding?: unknown; accountId?: string }
  assert.equal(embeddingInstance.binding, mockAiBinding, 'embeddingProvider must configure native binding')
  assert.equal(embeddingInstance.accountId, '', 'embeddingProvider must not configure REST credentials')

  // Verify generation provider selected native binding
  const generationConfig = (providers.generationProvider as unknown as { config: Record<string, unknown> }).config
  assert.ok('binding' in generationConfig, 'generationProvider must configure native binding')
  assert.equal(generationConfig.binding, mockAiBinding)
  assert.equal('accountId' in generationConfig, false, 'generationProvider must not configure REST credentials')
})




