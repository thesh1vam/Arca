/**
 * Arca Infrastructure Resilience & Consistency Unit Tests (Phase 11.1 Pass 4)
 *
 * Validates resilience and failure recovery across D1, Vectorize, and Workers AI:
 * - D1 query and write failure handling with parameterized batch slicing (<= 50 params)
 * - Vectorize upsert failure marking document as failed
 * - Safe rollback compensation and pre-existing vector preservation
 * - Vectorize query failure and timeout handling without false-success
 * - D1 hydration failure distinction from genuine zero-match retrieval
 * - Embedding generation failure handling during ingestion pipeline
 * - Retrieval failure propagation to downstream generation services
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CloudflareStorageProvider,
  DryRunStorageProvider,
} from '../ingestion/storage.ts'
import {
  CloudflareVectorSearchProvider,
  MockVectorSearchProvider,
} from '../retrieval/vector-search.ts'
import {
  D1ChunkHydrationProvider,
  MockChunkHydrationProvider,
} from '../retrieval/hydration.ts'
import { SemanticRetriever } from '../retrieval/retriever.ts'
import {
  HydrationError,
  VectorSearchError,
} from '../retrieval/types.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import { ArchitectureGenerator } from '../generation/generator.ts'
import {
  MockGenerationProvider,
  GenerationProviderError,
} from '../generation/index.ts'
import { runIngestionPipeline } from '../ingestion/pipeline.ts'
import { loadIngestionConfig } from '../ingestion/config.ts'
import type { IngestionChunk } from '../ingestion/types.ts'

test('resilience: D1 chunk write failure slices rollback deletion to respect parameter limits (>50 chunks)', async () => {
  const originalFetch = globalThis.fetch
  const d1Deletes: string[][] = []

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-resilience' },
          }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-resilience' } }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-resilience' } }),
        } as unknown as Response
      }

      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          // No chunks exist yet
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [{ results: [] }] }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'failed'")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
        if (body.sql?.includes('DELETE FROM chunks WHERE chunk_id IN')) {
          // Record the params passed into DELETE query to verify batch parameter limits
          d1Deletes.push(body.params)
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          // Simulate failure during D1 insert
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 disk lock or transaction contention',
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc-test',
      apiToken: 'tok-test',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    // Generate 65 new chunks to exceed SQLite 50-parameter slice bound
    const chunks: IngestionChunk[] = Array.from({ length: 65 }, (_, i) => ({
      chunkId: `chk-bulk-${i}`,
      documentId: 'doc-large-1',
      sourceId: 'src-test',
      sourceTitle: 'Test Source',
      sectionHierarchy: ['Section'],
      topics: ['testing'],
      content: `Content for chunk ${i}`,
      contentHash: `hash-${i}`,
      charCount: 20,
      tokenCount: 5,
      sequenceIndex: i,
    }))
    const vectors = chunks.map(() => new Array(768).fill(0.1))

    await assert.rejects(async () => {
      await provider.saveChunks('doc-large-1', chunks, vectors)
    }, /D1 disk lock or transaction contention/i)

    // Verify D1 rollback deletes were chunked into slices <= 50 + documentId
    assert.ok(d1Deletes.length >= 2, 'Must execute at least 2 DELETE queries for 65 items')
    for (const deleteParams of d1Deletes) {
      // Params include slice chunk_ids + 1 document_id
      assert.ok(deleteParams.length <= 51, 'Batch query must not exceed 51 bound parameters')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('resilience: Vectorize upsert failure marks document as failed in D1', async () => {
  const originalFetch = globalThis.fetch
  let markFailedCalled = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return {
          ok: false,
          status: 503,
          text: async () => 'Vectorize service unavailable',
        } as unknown as Response
      }

      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [{ results: [] }] }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          // Document was pending
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ ingestion_status: 'pending', chunk_count: 0 }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'failed'")) {
          markFailedCalled = true
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc-test',
      apiToken: 'tok-test',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunks: IngestionChunk[] = [
      {
        chunkId: 'chk-1',
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Test Source',
        sectionHierarchy: ['Section'],
        topics: ['testing'],
        content: 'Content 1',
        contentHash: 'hash-1',
        charCount: 9,
        tokenCount: 2,
        sequenceIndex: 0,
      },
    ]

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', chunks, [new Array(768).fill(0.1)])
    }, /Vectorize upsert failed/i)

    assert.equal(markFailedCalled, true, 'Document must be marked failed when Vectorize upsert fails')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('resilience: Vectorize query timeout throws VectorSearchError with timeout disclosure', async () => {
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => {
      const err = new Error('The operation was aborted due to timeout')
      err.name = 'TimeoutError'
      throw err
    }) as typeof fetch

    const provider = new CloudflareVectorSearchProvider({
      accountId: 'acc-test',
      apiToken: 'tok-test',
      vectorizeIndexName: 'test-index',
    })

    await assert.rejects(async () => {
      await provider.search(new Array(768).fill(0.1))
    }, (err: unknown) => {
      assert.ok(err instanceof VectorSearchError)
      assert.ok((err as Error).message.includes('timed out'))
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('resilience: Vectorize query strips raw HTML gateway errors to prevent leak', async () => {
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async () => {
      return {
        ok: false,
        status: 504,
        text: async () => '<html><body>504 Gateway Time-out (Ray ID: abc-123)</body></html>',
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareVectorSearchProvider({
      accountId: 'acc-test',
      apiToken: 'tok-test',
      vectorizeIndexName: 'test-index',
    })

    await assert.rejects(async () => {
      await provider.search(new Array(768).fill(0.1))
    }, (err: unknown) => {
      assert.ok(err instanceof VectorSearchError)
      assert.equal((err as Error).message.includes('<html>'), false)
      assert.equal((err as Error).message.includes('Ray ID'), false)
      assert.ok((err as Error).message.includes('HTTP 504'))
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('resilience: D1 chunk hydration timeout throws HydrationError with timeout disclosure', async () => {
  const originalFetch = globalThis.fetch

  try {
    globalThis.fetch = (async () => {
      const err = new Error('Request timed out')
      err.name = 'TimeoutError'
      throw err
    }) as typeof fetch

    const provider = new D1ChunkHydrationProvider({
      accountId: 'acc-test',
      apiToken: 'tok-test',
      d1DatabaseId: 'db-test',
    })

    await assert.rejects(async () => {
      await provider.hydrateChunks([{ id: 'chk-1', score: 0.9 }])
    }, (err: unknown) => {
      assert.ok(err instanceof HydrationError)
      assert.ok((err as Error).message.includes('timed out'))
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('resilience: D1 hydration failure is strictly distinguished from zero-result search', async () => {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()

  // Case A: Vectorize returns empty matches
  vectorSearchProvider.registerRecord('chk-other', new Array(768).fill(0))
  const emptyHydration = new MockChunkHydrationProvider()
  const emptyRetriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider: new MockVectorSearchProvider(), // empty index
    hydrationProvider: emptyHydration,
  })

  const emptyResult = await emptyRetriever.retrieve('non-matching query')
  assert.equal(emptyResult.totalMatches, 0)
  assert.equal(emptyResult.chunks.length, 0)

  // Case B: Vectorize returns match, but D1 hydration throws HydrationError
  const failingHydration = new MockChunkHydrationProvider()
  failingHydration.hydrateChunks = async () => {
    throw new HydrationError('D1 database connection lost.')
  }

  const failingRetriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider: {
      async search() {
        return [{ id: 'chk-found-1', score: 0.9 }]
      },
    },
    hydrationProvider: failingHydration,
  })

  await assert.rejects(async () => {
    await failingRetriever.retrieve('valid query')
  }, (err: unknown) => {
    assert.ok(err instanceof HydrationError)
    assert.ok((err as Error).message.includes('connection lost'))
    return true
  })
})

test('resilience: embedding failure during ingestion pipeline reports failure without partial writes', async () => {
  const storage = new DryRunStorageProvider()
  const failingEmbeddingProvider = new MockEmbeddingProvider()
  failingEmbeddingProvider.generateEmbeddings = async () => {
    throw new Error('Workers AI embedding rate limit exceeded')
  }

  const summary = await runIngestionPipeline({
    config: loadIngestionConfig({ dryRun: true }),
    embeddingProvider: failingEmbeddingProvider,
    storageProvider: storage,
    targetSourceIds: ['src-amazon-dynamo-2007'],
  })

  assert.ok(summary.errors.length > 0)
  assert.equal(summary.errors[0]?.stage, 'persistence')
  assert.ok(summary.errors[0]?.message.includes('rate limit exceeded'))
  assert.equal(storage.savedChunks.length, 0, 'No chunks should be written when embeddings fail')
})

test('resilience: downstream generator surfaces retrieval failure as SERVICE_UNAVAILABLE', async () => {
  const failingRetriever = new SemanticRetriever({
    embeddingProvider: new MockEmbeddingProvider(),
    vectorSearchProvider: {
      async search() {
        throw new VectorSearchError('Vectorize cluster network partition')
      },
    },
    hydrationProvider: new MockChunkHydrationProvider(),
  })

  const generator = new ArchitectureGenerator({
    retriever: failingRetriever,
    generationProvider: new MockGenerationProvider(),
  })

  await assert.rejects(async () => {
    await generator.generate({
      requirements: {
        id: 'req-resilience-1',
        systemName: 'Resilience Test System',
        description: 'High availability system',
        functionalRequirements: [],
        nonFunctionalRequirements: [],
        constraints: [],
        assumptions: [],
      },
    })
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationProviderError)
    const providerErr = err as GenerationProviderError
    assert.equal(providerErr.code, 'SERVICE_UNAVAILABLE')
    assert.ok(providerErr.message.includes('Semantic retrieval failed'))
    return true
  })
})
