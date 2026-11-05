/**
 * Embedding Client Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MockEmbeddingProvider,
  WorkersAIEmbeddingProvider,
} from '../ingestion/embeddings.ts'
import { GenerationProviderError } from '../generation/types.ts'

test('MockEmbeddingProvider outputs vectors matching specified dimensions', async () => {
  const provider = new MockEmbeddingProvider({ dimensions: 768 })
  const vectors = await provider.generateEmbeddings(['Hello world', 'Consistent hashing'])

  assert.equal(vectors.length, 2)
  assert.equal(vectors[0]?.length, 768)
  assert.equal(vectors[1]?.length, 768)
})

test('MockEmbeddingProvider generates deterministic vectors for identical text', async () => {
  const provider = new MockEmbeddingProvider({ dimensions: 768 })
  const vec1 = await provider.generateEmbeddings(['Deterministic text passage'])
  const vec2 = await provider.generateEmbeddings(['Deterministic text passage'])

  assert.deepEqual(vec1[0], vec2[0])
})

test('WorkersAIEmbeddingProvider validates vector dimensions and throws on mismatch', async () => {
  // Mock global fetch to return a vector with wrong dimensions (e.g. 512 instead of 768)
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            data: [new Array(512).fill(0.1)],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 1,
    })

    await assert.rejects(async () => {
      await provider.generateEmbeddings(['Test text'])
    }, /expected 768/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('WorkersAIEmbeddingProvider retries on transient 429 and succeeds', async () => {
  const originalFetch = globalThis.fetch
  let callCount = 0

  try {
    globalThis.fetch = (async () => {
      callCount++
      if (callCount === 1) {
        // Return 429 rate limit first
        return {
          ok: false,
          status: 429,
          text: async () => 'Rate limit exceeded: neurons depleted',
        } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            data: [new Array(768).fill(0.2)],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 2,
      throttleDelayMs: 0,
    })

    const vectors = await provider.generateEmbeddings(['Retry test'])
    assert.equal(vectors.length, 1)
    assert.equal(vectors[0]?.length, 768)
    assert.equal(callCount, 2)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('WorkersAIEmbeddingProvider immediately throws permanent 401 error without retrying', async () => {
  const originalFetch = globalThis.fetch
  let callCount = 0

  try {
    globalThis.fetch = (async () => {
      callCount++
      return {
        ok: false,
        status: 401,
        text: async () => 'Unauthorized: Invalid Cloudflare API token',
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'bad-token',
      dimensions: 768,
      maxRetries: 3,
      throttleDelayMs: 0,
    })

    await assert.rejects(async () => {
      await provider.generateEmbeddings(['Test fail fast'])
    }, /HTTP 401/i)

    // Permanent error must NOT retry
    assert.equal(callCount, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('WorkersAIEmbeddingProvider throws on response batch size mismatch', async () => {
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            // Sent 2 texts, but Workers AI only returned 1 vector
            data: [new Array(768).fill(0.1)],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 1,
    })

    await assert.rejects(async () => {
      await provider.generateEmbeddings(['Text 1', 'Text 2'])
    }, /returned 1 vectors for batch of 2 texts/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('WorkersAIEmbeddingProvider throws on non-finite vector components', async () => {
  const originalFetch = globalThis.fetch

  try {
    const corruptVector = new Array(768).fill(0.1)
    corruptVector[10] = NaN

    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            data: [corruptVector],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 1,
    })

    await assert.rejects(async () => {
      await provider.generateEmbeddings(['Text with NaN embedding'])
    }, /non-finite value at vector/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

// ============================================================================
// PHASE 11.5 PASS 3.2: EMBEDDING DAILY-QUOTA FAST-FAIL & ERROR CLASSIFICATION
// ============================================================================

test('Phase 11.5 Pass 3.2: WorkersAIEmbeddingProvider REST path fails immediately on daily quota exhaustion with 0 retries and QUOTA_EXHAUSTED', async () => {
  const originalFetch = globalThis.fetch
  let fetchCallCount = 0

  try {
    globalThis.fetch = (async () => {
      fetchCallCount++
      return {
        ok: false,
        status: 429,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: async () => JSON.stringify({
          errors: [{ code: 10016, message: 'Daily neuron quota exceeded for model @cf/baai/bge-base-en-v1.5' }],
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 3,
      throttleDelayMs: 0,
    })

    await assert.rejects(async () => {
      await provider.generateEmbeddings(['Test prompt during quota outage'])
    }, (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'QUOTA_EXHAUSTED')
      assert.ok(typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0)
      assert.ok(typeof err.resetEpochSeconds === 'number' && err.resetEpochSeconds > 0)
      assert.ok(err.message.includes('00:00 UTC'))
      return true
    })

    // CRITICAL: Must NOT retry when daily quota is exhausted!
    assert.equal(fetchCallCount, 1, 'Daily quota exhaustion must fail immediately with 0 retries')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 11.5 Pass 3.2: WorkersAIEmbeddingProvider REST path preserves exponential retries on temporary UPSTREAM_RATE_LIMITED', async () => {
  const originalFetch = globalThis.fetch
  let fetchCallCount = 0

  try {
    globalThis.fetch = (async () => {
      fetchCallCount++
      if (fetchCallCount < 3) {
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'content-type': 'application/json', 'retry-after': '1' }),
          text: async () => JSON.stringify({
            errors: [{ code: 10016, message: 'Rate limit exceeded' }],
          }),
        } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          result: {
            data: [new Array(768).fill(0.333)],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new WorkersAIEmbeddingProvider({
      accountId: 'mock-account',
      apiToken: 'mock-token',
      dimensions: 768,
      maxRetries: 3,
      throttleDelayMs: 0,
    })

    const vectors = await provider.generateEmbeddings(['Test transient rate limit'])
    assert.equal(vectors.length, 1)
    assert.equal(vectors[0]?.length, 768)
    assert.equal(fetchCallCount, 3, 'Must retry on temporary upstream rate limiting until success')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 11.5 Pass 3.2: WorkersAIEmbeddingProvider binding path normalizes daily quota exhaustion to QUOTA_EXHAUSTED', async () => {
  const mockAiBinding = {
    async run() {
      throw new Error('Workers AI binding execution failed: 10016: Daily neuron quota exceeded')
    },
  }

  const provider = new WorkersAIEmbeddingProvider({
    binding: mockAiBinding,
    dimensions: 768,
  })

  await assert.rejects(async () => {
    await provider.generateEmbeddings(['Test binding quota exhaustion'])
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationProviderError)
    assert.equal(err.code, 'QUOTA_EXHAUSTED')
    assert.ok(typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0)
    assert.ok(err.message.includes('00:00 UTC'))
    return true
  })
})

test('Phase 11.5 Pass 3.2: WorkersAIEmbeddingProvider binding path normalizes temporary rate limit to UPSTREAM_RATE_LIMITED', async () => {
  const mockAiBinding = {
    async run() {
      throw new Error('Workers AI binding execution failed: 10016: Rate limit exceeded')
    },
  }

  const provider = new WorkersAIEmbeddingProvider({
    binding: mockAiBinding,
    dimensions: 768,
  })

  await assert.rejects(async () => {
    await provider.generateEmbeddings(['Test binding rate limit'])
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationProviderError)
    assert.equal(err.code, 'UPSTREAM_RATE_LIMITED')
    return true
  })
})

test('Phase 11.5 Pass 3.2: WorkersAIEmbeddingProvider preserves AbortError immediately without retrying or wrapping', async () => {
  const mockAiBinding = {
    async run() {
      const abortErr = new Error('The operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    },
  }

  const provider = new WorkersAIEmbeddingProvider({
    binding: mockAiBinding,
    dimensions: 768,
  })

  await assert.rejects(async () => {
    await provider.generateEmbeddings(['Test abort propagation'])
  }, (err: unknown) => {
    assert.ok(err instanceof Error)
    assert.equal(err.name, 'AbortError')
    return true
  })
})

