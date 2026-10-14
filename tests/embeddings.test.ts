/**
 * Embedding Client Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MockEmbeddingProvider,
  WorkersAIEmbeddingProvider,
} from '../ingestion/embeddings.ts'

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
