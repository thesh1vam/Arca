/**
 * Arca Semantic Retrieval Unit & Integration Tests (Phase 5)
 *
 * Tests the complete semantic retrieval pipeline using deterministic mock
 * and simulated Cloudflare providers:
 * - Query embedding generation and dimension/value validation
 * - Vectorize top-K nearest-neighbor search and empty result handling
 * - D1 chunk hydration, parameterized SQL, and missing-record resilience
 * - Ranking preservation after relational hydration
 * - Context construction, deduplication, topic/source-type filtering
 * - Source diversity rules and context token budget enforcement
 * - Grounded Citation creation with authentic metadata (never fabricated)
 * - Error handling for malformed provider responses
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MockEmbeddingProvider,
} from '../ingestion/embeddings.ts'
import type { EmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  constructRetrievalContext,
  estimateTokenCount,
} from '../retrieval/context.ts'
import {
  D1ChunkHydrationProvider,
  MockChunkHydrationProvider,
  parseVectorRecordId,
} from '../retrieval/hydration.ts'
import { buildVectorRecordId } from '../ingestion/storage.ts'
import fs from 'node:fs'
import path from 'node:path'
import type { CloudflareD1HydrationConfig, D1DatabaseBinding } from '../retrieval/hydration.ts'
import { SemanticRetriever } from '../retrieval/retriever.ts'
import {
  EmbeddingGenerationError,
  HydrationError,
  InvalidQueryError,
  VectorSearchError,
} from '../retrieval/types.ts'
import type {
  HydratedChunk,
  VectorSearchMatch,
} from '../retrieval/types.ts'
import {
  CloudflareVectorSearchProvider,
  MockVectorSearchProvider,
} from '../retrieval/vector-search.ts'
import type { VectorizeIndexBinding } from '../retrieval/vector-search.ts'
import { retrievalResultSchema } from '../validation/retrieval.ts'

test('SemanticRetriever rejects empty, whitespace, and oversized queries', async () => {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()
  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // Empty string
  await assert.rejects(async () => {
    await retriever.retrieve('')
  }, InvalidQueryError)

  // Whitespace only
  await assert.rejects(async () => {
    await retriever.retrieve('   \t\n  ')
  }, InvalidQueryError)

  // Exceeds 2000 characters
  const longQuery = 'a'.repeat(2001)
  await assert.rejects(async () => {
    await retriever.retrieve(longQuery)
  }, InvalidQueryError)
})

test('SemanticRetriever throws on embedding generation failure, dimension mismatch, or non-finite values', async () => {
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 1. Embedding provider throws error
  const failingEmbeddingProvider: EmbeddingProvider = {
    modelId: 'test-model',
    dimensions: 768,
    async generateEmbeddings() {
      throw new Error('Cloudflare Workers AI down')
    },
  }
  const retriever1 = new SemanticRetriever({
    embeddingProvider: failingEmbeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })
  await assert.rejects(async () => {
    await retriever1.retrieve('valid query')
  }, EmbeddingGenerationError)

  // 2. Embedding provider returns incorrect dimensions (e.g. 384 instead of 768)
  const mismatchEmbeddingProvider: EmbeddingProvider = {
    modelId: 'test-model',
    dimensions: 768,
    async generateEmbeddings() {
      return [new Array(384).fill(0.1)]
    },
  }
  const retriever2 = new SemanticRetriever({
    embeddingProvider: mismatchEmbeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })
  await assert.rejects(async () => {
    await retriever2.retrieve('valid query')
  }, EmbeddingGenerationError)

  // 3. Embedding provider returns non-finite values (NaN / Infinity)
  const invalidValEmbeddingProvider: EmbeddingProvider = {
    modelId: 'test-model',
    dimensions: 768,
    async generateEmbeddings() {
      const vec = new Array(768).fill(0.1)
      vec[10] = Number.NaN
      return [vec]
    },
  }
  const retriever3 = new SemanticRetriever({
    embeddingProvider: invalidValEmbeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })
  await assert.rejects(async () => {
    await retriever3.retrieve('valid query')
  }, EmbeddingGenerationError)
})

test('SemanticRetriever returns empty result when Vectorize finds no matches', async () => {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider() // empty index
  const hydrationProvider = new MockChunkHydrationProvider()
  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const result = await retriever.retrieve('distributed storage partitioning')

  assert.equal(result.query, 'distributed storage partitioning')
  assert.equal(result.totalMatches, 0)
  assert.equal(result.hydratedCount, 0)
  assert.equal(result.selectedCount, 0)
  assert.equal(result.chunks.length, 0)
  assert.equal(result.citations.length, 0)
  assert.equal(result.sourcesIncluded.length, 0)
  assert.ok(result.executionTimeMs >= 0)
})

test('CloudflareVectorSearchProvider handles live API search, filters, and error cases', async () => {
  const originalFetch = globalThis.fetch

  try {
    // 1. Successful query
    let sentFilter: Record<string, string> | undefined
    let sentTopK = 0

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      sentFilter = body.filter
      sentTopK = body.topK

      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {
            count: 2,
            matches: [
              { id: 'chk-dynamo-1', score: 0.92, metadata: { sourceId: 'src-dynamo' } },
              { id: 'chk-dynamo-2', score: 0.85, metadata: { sourceId: 'src-dynamo' } },
            ],
          },
        }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareVectorSearchProvider({
      accountId: 'test-account',
      apiToken: 'test-token',
      vectorizeIndexName: 'test-index',
    })

    const testVector = new Array(768).fill(0.1)
    const matches = await provider.search(testVector, {
      topK: 10,
      filterSourceId: 'src-dynamo',
    })

    assert.equal(matches.length, 2)
    assert.equal(matches[0]?.id, 'chk-dynamo-1')
    assert.equal(matches[0]?.score, 0.92)
    assert.equal(sentTopK, 10)
    assert.deepEqual(sentFilter, { sourceId: 'src-dynamo' })

    // 2. HTTP Error handling
    globalThis.fetch = (async () => {
      return {
        ok: false,
        status: 500,
        text: async () => 'Vectorize internal worker error',
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.search(testVector)
    }, VectorSearchError)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('D1ChunkHydrationProvider executes parameterized queries and handles network errors', async () => {
  const originalFetch = globalThis.fetch

  try {
    let capturedSql = ''
    let capturedParams: readonly unknown[] = []

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      capturedSql = body.sql
      capturedParams = body.params

      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [
            {
              results: [
                {
                  chunk_id: 'chk-1',
                  document_id: 'doc-1',
                  source_id: 'src-1',
                  source_title: 'Amazon Dynamo',
                  section_title: 'Partitioning',
                  section_hierarchy_json: '["Architecture", "Partitioning"]',
                  page_number: 4,
                  topics_json: '["consistent-hashing", "partitioning"]',
                  content: 'Dynamo relies on consistent hashing for partitioning.',
                  content_hash: 'hash-1',
                  token_count: 12,
                  char_count: 52,
                  document_title: 'Amazon Dynamo (2007)',
                  canonical_url: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
                  publisher: 'Amazon.com, Inc.',
                  source_type: 'paper',
                  licensing_tier: 'open-access',
                },
              ],
            },
          ],
        }),
      } as unknown as Response
    }) as typeof fetch

    const config: CloudflareD1HydrationConfig = {
      accountId: 'test-account',
      apiToken: 'test-token',
      d1DatabaseId: 'test-db',
    }
    const provider = new D1ChunkHydrationProvider(config)

    const matches: readonly VectorSearchMatch[] = [{ id: 'chk-1', score: 0.95 }]
    const hydrated = await provider.hydrateChunks(matches)

    assert.equal(hydrated.length, 1)
    const chunk = hydrated[0]
    assert.ok(chunk)
    assert.equal(chunk.chunkId, 'chk-1')
    assert.equal(chunk.sourceTitle, 'Amazon Dynamo')
    assert.equal(chunk.sourceType, 'paper')
    assert.deepEqual(chunk.sectionHierarchy, ['Architecture', 'Partitioning'])
    assert.deepEqual(chunk.topics, ['consistent-hashing', 'partitioning'])

    // Verify SQL parameterization
    assert.ok(capturedSql.includes('WHERE c.chunk_id IN (?)'))
    assert.deepEqual(capturedParams, ['chk-1'])

    // 2. Query error handling
    globalThis.fetch = (async () => {
      return {
        ok: false,
        status: 500,
        text: async () => 'D1 lock contention',
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.hydrateChunks(matches)
    }, HydrationError)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Chunk hydration strictly preserves vector match ranking and handles missing records without crashing', async () => {
  const hydrationProvider = new MockChunkHydrationProvider()

  // Register records out-of-order in D1
  hydrationProvider.registerChunk({
    chunkId: 'chk-rank-2',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourceTitle: 'Paper 1',
    canonicalUrl: 'https://example.com/p1',
    publisher: 'Publisher 1',
    sourceType: 'paper',
    content: 'Content 2',
    contentHash: 'hash-2',
  })
  hydrationProvider.registerChunk({
    chunkId: 'chk-rank-1',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourceTitle: 'Paper 1',
    canonicalUrl: 'https://example.com/p1',
    publisher: 'Publisher 1',
    sourceType: 'paper',
    content: 'Content 1',
    contentHash: 'hash-1',
  })
  // Notice: 'chk-missing-3' is NOT registered in D1 (simulating a stale or deleted vector)

  const matches: readonly VectorSearchMatch[] = [
    { id: 'chk-rank-1', score: 0.98 },
    { id: 'chk-missing-3', score: 0.85 }, // Missing in D1!
    { id: 'chk-rank-2', score: 0.76 },
  ]

  const hydrated = await hydrationProvider.hydrateChunks(matches)

  // 1. Missing record was skipped gracefully without crashing or fabricating fake text!
  assert.equal(hydrated.length, 2)

  // 2. Exact ranking order from vector search matches is preserved!
  assert.equal(hydrated[0]?.chunkId, 'chk-rank-1')
  assert.equal(hydrated[0]?.score, 0.98)
  assert.equal(hydrated[0]?.rank, 1)

  assert.equal(hydrated[1]?.chunkId, 'chk-rank-2')
  assert.equal(hydrated[1]?.score, 0.76)
  assert.equal(hydrated[1]?.rank, 2)
})

test('Context construction deduplicates chunks by content hash and chunkId', () => {
  const chunks: HydratedChunk[] = [
    {
      chunkId: 'chk-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title 1',
      canonicalUrl: 'https://example.com/1',
      publisher: 'Publisher',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['partitioning'],
      content: 'Unique text passage 1',
      contentHash: 'hash-A',
      charCount: 22,
      tokenCount: 6,
      score: 0.95,
      rank: 1,
    },
    {
      // Duplicate chunkId
      chunkId: 'chk-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title 1',
      canonicalUrl: 'https://example.com/1',
      publisher: 'Publisher',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['partitioning'],
      content: 'Duplicate text passage 1',
      contentHash: 'hash-B',
      charCount: 24,
      tokenCount: 6,
      score: 0.90,
      rank: 2,
    },
    {
      // Different chunkId but identical contentHash
      chunkId: 'chk-3',
      documentId: 'doc-2',
      sourceId: 'src-2',
      sourceTitle: 'Title 2',
      canonicalUrl: 'https://example.com/2',
      publisher: 'Publisher',
      sourceType: 'documentation',
      sectionHierarchy: [],
      topics: ['partitioning'],
      content: 'Unique text passage 1',
      contentHash: 'hash-A', // duplicate hash!
      charCount: 22,
      tokenCount: 6,
      score: 0.88,
      rank: 3,
    },
    {
      chunkId: 'chk-4',
      documentId: 'doc-3',
      sourceId: 'src-3',
      sourceTitle: 'Title 3',
      canonicalUrl: 'https://example.com/3',
      publisher: 'Publisher',
      sourceType: 'book',
      sectionHierarchy: [],
      topics: ['replication'],
      content: 'Distinct text passage 4',
      contentHash: 'hash-C',
      charCount: 23,
      tokenCount: 6,
      score: 0.82,
      rank: 4,
    },
  ]

  const { selectedChunks } = constructRetrievalContext(chunks)

  // Out of 4 chunks, only chk-1 and chk-4 are distinct
  assert.equal(selectedChunks.length, 2)
  assert.equal(selectedChunks[0]?.chunkId, 'chk-1')
  assert.equal(selectedChunks[1]?.chunkId, 'chk-4')
})

test('Context construction applies score thresholds, topic filters, and source type filters', () => {
  const chunks: HydratedChunk[] = [
    {
      chunkId: 'chk-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title 1',
      canonicalUrl: 'https://example.com/1',
      publisher: 'Pub',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['consistent-hashing'],
      content: 'Passage 1',
      contentHash: 'hash-1',
      charCount: 9,
      tokenCount: 3,
      score: 0.88,
      rank: 1,
    },
    {
      chunkId: 'chk-2',
      documentId: 'doc-2',
      sourceId: 'src-2',
      sourceTitle: 'Title 2',
      canonicalUrl: 'https://example.com/2',
      publisher: 'Pub',
      sourceType: 'documentation',
      sectionHierarchy: [],
      topics: ['consensus-protocols'],
      content: 'Passage 2',
      contentHash: 'hash-2',
      charCount: 9,
      tokenCount: 3,
      score: 0.40, // Below default minScore 0.5!
      rank: 2,
    },
    {
      chunkId: 'chk-3',
      documentId: 'doc-3',
      sourceId: 'src-3',
      sourceTitle: 'Title 3',
      canonicalUrl: 'https://example.com/3',
      publisher: 'Pub',
      sourceType: 'book',
      sectionHierarchy: [],
      topics: ['replication'],
      content: 'Passage 3',
      contentHash: 'hash-3',
      charCount: 9,
      tokenCount: 3,
      score: 0.75,
      rank: 3,
    },
  ]

  // 1. Min score drops chunk 2
  const res1 = constructRetrievalContext(chunks, { query: 'test', minScore: 0.7 })
  assert.equal(res1.selectedChunks.length, 2)
  assert.equal(res1.selectedChunks.map((c) => c.chunkId).includes('chk-2'), false)

  // 2. Source type filter restricts to paper
  const res2 = constructRetrievalContext(chunks, {
    query: 'test',
    filterSourceTypes: ['paper'],
  })
  assert.equal(res2.selectedChunks.length, 1)
  assert.equal(res2.selectedChunks[0]?.chunkId, 'chk-1')

  // 3. Topic filter restricts to consistent-hashing
  const res3 = constructRetrievalContext(chunks, {
    query: 'test',
    filterTopics: ['consistent-hashing'],
  })
  assert.equal(res3.selectedChunks.length, 1)
  assert.equal(res3.selectedChunks[0]?.chunkId, 'chk-1')
})

test('Context construction enforces source diversity and backfills when budget permits', () => {
  // 5 chunks from src-A and 1 chunk from src-B
  const chunks: HydratedChunk[] = [
    {
      chunkId: 'chk-A1',
      documentId: 'doc-A',
      sourceId: 'src-A',
      sourceTitle: 'Source A',
      canonicalUrl: 'https://example.com/a',
      publisher: 'Pub A',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['caching'],
      content: 'A1 text',
      contentHash: 'h-a1',
      charCount: 100,
      tokenCount: 25,
      score: 0.99,
      rank: 1,
    },
    {
      chunkId: 'chk-A2',
      documentId: 'doc-A',
      sourceId: 'src-A',
      sourceTitle: 'Source A',
      canonicalUrl: 'https://example.com/a',
      publisher: 'Pub A',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['caching'],
      content: 'A2 text',
      contentHash: 'h-a2',
      charCount: 100,
      tokenCount: 25,
      score: 0.98,
      rank: 2,
    },
    {
      chunkId: 'chk-A3',
      documentId: 'doc-A',
      sourceId: 'src-A',
      sourceTitle: 'Source A',
      canonicalUrl: 'https://example.com/a',
      publisher: 'Pub A',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['caching'],
      content: 'A3 text',
      contentHash: 'h-a3',
      charCount: 100,
      tokenCount: 25,
      score: 0.97,
      rank: 3,
    },
    {
      chunkId: 'chk-B1',
      documentId: 'doc-B',
      sourceId: 'src-B',
      sourceTitle: 'Source B',
      canonicalUrl: 'https://example.com/b',
      publisher: 'Pub B',
      sourceType: 'paper',
      sectionHierarchy: [],
      topics: ['caching'],
      content: 'B1 text',
      contentHash: 'h-b1',
      charCount: 100,
      tokenCount: 25,
      score: 0.90,
      rank: 4,
    },
  ]

  // With maxChunksPerSource = 1 and maxContextTokens = 100:
  // Pass 1 picks chk-A1 (src-A count = 1) and chk-B1 (src-B count = 1).
  // Total tokens = 50. Budget remaining = 50.
  // Pass 2 backfills chk-A2 and chk-A3 from the deferred pool!
  const res = constructRetrievalContext(chunks, {
    query: 'test',
    maxChunksPerSource: 1,
    maxContextTokens: 60, // Only enough for 2 chunks!
  })

  // Even though chk-A2 and chk-A3 had higher scores than chk-B1,
  // diversity ensured chk-B1 was selected in pass 1 rather than being starved out!
  assert.equal(res.selectedChunks.length, 2)
  assert.equal(res.selectedChunks[0]?.chunkId, 'chk-A1')
  assert.equal(res.selectedChunks[1]?.chunkId, 'chk-B1')
  assert.deepEqual([...res.sourcesIncluded].sort(), ['Source A', 'Source B'])
})

test('Context construction creates authentic Citation objects without fabricated URLs', () => {
  const chunks: HydratedChunk[] = [
    {
      chunkId: 'chk-dynamo-part-1-a1b2c3d4',
      documentId: 'doc-amazon-dynamo-2007',
      sourceId: 'src-amazon-dynamo-2007',
      sourceTitle: 'Amazon Dynamo (2007)',
      canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
      publisher: 'Amazon.com, Inc.',
      sourceType: 'paper',
      sectionTitle: 'Consistent Hashing and Partitioning',
      sectionHierarchy: ['Section 4: System Architecture', 'Partitioning Algorithm'],
      topics: ['consistent-hashing', 'partitioning'],
      content:
        'The primary partitioning algorithm relies on consistent hashing to distribute load across multiple storage nodes.',
      contentHash: 'hash-dynamo',
      charCount: 111,
      tokenCount: 28,
      score: 0.9452,
      rank: 1,
    },
  ]

  const { citations } = constructRetrievalContext(chunks)
  assert.equal(citations.length, 1)

  const cit = citations[0]
  assert.ok(cit)
  assert.equal(cit.id, 'chk-dynamo-part-1-a1b2c3d4')
  assert.equal(cit.sourceTitle, 'Amazon Dynamo (2007)')
  assert.equal(cit.documentId, 'doc-amazon-dynamo-2007')
  assert.equal(cit.chunkId, 'chk-dynamo-part-1-a1b2c3d4')
  assert.equal(cit.sourceType, 'paper')
  assert.equal(cit.author, 'Amazon.com, Inc.')
  assert.equal(cit.section, 'Consistent Hashing and Partitioning')
  assert.equal(
    cit.snippet,
    'The primary partitioning algorithm relies on consistent hashing to distribute load across multiple storage nodes.'
  )
  assert.equal(cit.relevanceScore, 0.945)
  // URL is the genuine canonical URL from the stored record, never invented!
  assert.equal(
    cit.metadata?.canonicalUrl,
    'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf'
  )
})

test('estimateTokenCount approximates ~4 chars per token deterministically', () => {
  assert.equal(estimateTokenCount(''), 0)
  assert.equal(estimateTokenCount('abcd'), 1)
  assert.equal(estimateTokenCount('abcdefgh'), 2)
  assert.equal(estimateTokenCount(100), 25)
})

test('End-to-end SemanticRetriever execution validates against retrievalResultSchema', async () => {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // Register real architectural seed documents
  const dynamoVector = await embeddingProvider.generateEmbeddings([
    'Amazon Dynamo consistent hashing virtual nodes partition rebalancing',
  ])
  const spannerVector = await embeddingProvider.generateEmbeddings([
    'Google Spanner TrueTime API external consistency atomic transactions',
  ])

  vectorSearchProvider.registerRecord('chk-dynamo-1', dynamoVector[0]!, {
    sourceId: 'src-amazon-dynamo-2007',
  })
  vectorSearchProvider.registerRecord('chk-spanner-1', spannerVector[0]!, {
    sourceId: 'src-google-spanner-2012',
  })

  hydrationProvider.registerChunk({
    chunkId: 'chk-dynamo-1',
    documentId: 'doc-dynamo',
    sourceId: 'src-amazon-dynamo-2007',
    sourceTitle: 'Amazon Dynamo: Highly Available Key-Value Store',
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    publisher: 'Amazon.com, Inc.',
    sourceType: 'paper',
    sectionTitle: 'Consistent Hashing',
    sectionHierarchy: ['System Architecture', 'Consistent Hashing'],
    topics: ['consistent-hashing', 'distributed-storage'],
    content: 'Dynamo uses consistent hashing to partition data across virtual nodes on a ring.',
    contentHash: 'hash-dyn-1',
  })

  hydrationProvider.registerChunk({
    chunkId: 'chk-spanner-1',
    documentId: 'doc-spanner',
    sourceId: 'src-google-spanner-2012',
    sourceTitle: 'Spanner: Google Globally-Distributed Database',
    canonicalUrl: 'https://research.google/pubs/spanner-googles-globally-distributed-database/',
    publisher: 'Google, Inc.',
    sourceType: 'paper',
    sectionTitle: 'TrueTime API',
    sectionHierarchy: ['Architecture', 'TrueTime'],
    topics: ['atomic-transactions', 'distributed-databases'],
    content: 'Spanner relies on TrueTime API backed by GPS and atomic clocks for external consistency.',
    contentHash: 'hash-span-1',
  })

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // Query specifically targeting consistent hashing
  const result = await retriever.retrieve({
    query: 'How does consistent hashing partition storage nodes across a ring?',
    topK: 5,
    minScore: 0.1, // mock cosine similarity
  })

  // Validate that result passes runtime schema validation
  const validation = retrievalResultSchema.safeParse(result)
  assert.equal(validation.success, true)

  assert.equal(result.query, 'How does consistent hashing partition storage nodes across a ring?')
  assert.ok(result.chunks.length > 0)
  assert.ok(result.citations.length > 0)
  assert.equal(result.totalMatches, 2)
  assert.equal(result.hydratedCount, 2)
  assert.ok(result.sourcesIncluded.includes('Amazon Dynamo: Highly Available Key-Value Store'))
})

test('CloudflareVectorSearchProvider operates with native VectorizeIndex binding', async () => {
  let capturedQueryOptions: unknown
  const mockBinding = {
    async query(vector: readonly number[], options?: unknown) {
      capturedQueryOptions = options
      return {
        count: 1,
        matches: [{ id: 'chk-native-1', score: 0.99, metadata: { sourceId: 'src-1' } }],
      }
    },
  }

  const provider = new CloudflareVectorSearchProvider({ binding: mockBinding })
  const testVector = new Array(768).fill(0.1)
  const matches = await provider.search(testVector, {
    topK: 7,
    filterSourceId: 'src-1',
  })

  assert.equal(matches.length, 1)
  assert.equal(matches[0]?.id, 'chk-native-1')
  assert.equal(matches[0]?.score, 0.99)
  assert.deepEqual(capturedQueryOptions, {
    topK: 7,
    returnValues: false,
    returnMetadata: 'all',
    filter: { sourceId: 'src-1' },
  })
})

test('D1ChunkHydrationProvider operates with native D1Database binding', async () => {
  let capturedSql = ''
  let capturedParams: readonly unknown[] = []

  const mockDbBinding = {
    prepare(sql: string) {
      capturedSql = sql
      const statement = {
        bind(...params: readonly unknown[]) {
          capturedParams = params
          return statement
        },
        async all<T>() {
          const rows = [
            {
              chunk_id: 'chk-native-1',
              document_id: 'doc-native-1',
              source_id: 'src-native-1',
              source_title: 'Native Source',
              section_title: 'Overview',
              section_hierarchy_json: '["Section 1"]',
              page_number: 1,
              topics_json: '["native-binding"]',
              content: 'Native binding content text.',
              content_hash: 'hash-native-1',
              token_count: 5,
              char_count: 27,
              document_title: 'Native Source Title',
              canonical_url: 'https://example.com/native',
              publisher: 'Native Publisher',
              source_type: 'paper',
              licensing_tier: 'open-access',
            },
          ]
          return {
            success: true,
            results: rows as unknown as readonly T[],
          }
        },
      }
      return statement
    },
  }

  const provider = new D1ChunkHydrationProvider({ binding: mockDbBinding })
  const matches: readonly VectorSearchMatch[] = [{ id: 'chk-native-1', score: 0.95 }]
  const hydrated = await provider.hydrateChunks(matches)

  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]?.chunkId, 'chk-native-1')
  assert.equal(hydrated[0]?.sourceTitle, 'Native Source')
  assert.deepEqual(capturedParams, ['chk-native-1'])
  assert.ok(capturedSql.includes('WHERE c.chunk_id IN (?)'))
})

test('WorkersAIEmbeddingProvider operates with native AiBinding', async () => {
  const mockAiBinding = {
    async run(model: string, inputs: { text: string | readonly string[] }) {
      assert.equal(model, '@cf/baai/bge-base-en-v1.5')
      const texts = Array.isArray(inputs.text) ? inputs.text : [inputs.text]
      return {
        shape: [texts.length, 768],
        data: texts.map(() => new Array(768).fill(0.123)),
      }
    },
  }

  const provider = new (await import('../ingestion/embeddings.ts')).WorkersAIEmbeddingProvider({
    binding: mockAiBinding,
  })

  const vectors = await provider.generateEmbeddings(['test query for native binding'])
  assert.equal(vectors.length, 1)
  assert.equal(vectors[0]?.length, 768)
  assert.equal(vectors[0]?.[0], 0.123)
})

test('CloudflareVectorSearchProvider and D1ChunkHydrationProvider reject incomplete configs without fallback', () => {
  // Missing required credentials and no binding
  assert.throws(() => {
    new CloudflareVectorSearchProvider({
      accountId: '',
      apiToken: '',
      vectorizeIndexName: '',
    })
  }, VectorSearchError)

  assert.throws(() => {
    new D1ChunkHydrationProvider({
      accountId: '',
      apiToken: '',
      d1DatabaseId: '',
    })
  }, HydrationError)
})

test('CloudflareVectorSearchProvider surfaces malformed responses and API errors accurately', async () => {
  // 1. Native binding returns malformed object without matches array
  const malformedBinding = {
    async query() {
      return { count: 0 } as unknown as { count: number; matches: [] }
    },
  } as unknown as VectorizeIndexBinding
  const bindingProvider = new CloudflareVectorSearchProvider({ binding: malformedBinding })
  await assert.rejects(async () => {
    await bindingProvider.search(new Array(768).fill(0))
  }, /malformed response/i)

  // 2. REST API returns success: false
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: false,
          errors: [{ message: 'Index arca-knowledge-base not found' }],
        }),
      } as unknown as Response
    }) as typeof fetch

    const restProvider = new CloudflareVectorSearchProvider({
      accountId: 'acc-1',
      apiToken: 'tok-1',
      vectorizeIndexName: 'arca-knowledge-base',
    })

    await assert.rejects(async () => {
      await restProvider.search(new Array(768).fill(0))
    }, /Index arca-knowledge-base not found/)

    // 3. REST API returns malformed JSON without result.matches array
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: {},
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await restProvider.search(new Array(768).fill(0))
    }, /missing result\.matches array/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('D1ChunkHydrationProvider surfaces malformed responses and API errors accurately', async () => {
  // 1. Native binding returns malformed object without results array
  const malformedBinding = {
    prepare() {
      return {
        bind() {
          return {
            async all() {
              return { success: true } as unknown as { results: [] }
            },
          }
        },
      }
    },
  } as unknown as D1DatabaseBinding
  const bindingProvider = new D1ChunkHydrationProvider({ binding: malformedBinding })
  await assert.rejects(async () => {
    await bindingProvider.hydrateChunks([{ id: 'chk-1', score: 0.9 }])
  }, /missing results array/)

  // 2. REST API returns success: false
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: false,
          errors: [{ message: 'Database query execution failed' }],
        }),
      } as unknown as Response
    }) as typeof fetch

    const restProvider = new D1ChunkHydrationProvider({
      accountId: 'acc-1',
      apiToken: 'tok-1',
      d1DatabaseId: 'db-1',
    })

    await assert.rejects(async () => {
      await restProvider.hydrateChunks([{ id: 'chk-1', score: 0.9 }])
    }, /Database query execution failed/)

    // 3. REST API returns malformed JSON without result[0].results
    globalThis.fetch = (async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [{}],
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await restProvider.hydrateChunks([{ id: 'chk-1', score: 0.9 }])
    }, /missing result\[0\]\.results array/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.6.8 Investigation 3: Comprehensive Retrieval Identity & Metadata Fallback (All 13 Scenarios)', async () => {
  const provider = new MockChunkHydrationProvider()

  // Setup Document A (active gen 1)
  provider.registerChunk({
    chunkId: 'chk-shared',
    documentId: 'doc-A',
    sourceId: 'src-1',
    sourceTitle: 'Doc A Source',
    canonicalUrl: 'https://example.com/a',
    publisher: 'Pub A',
    sourceType: 'documentation',
    content: 'Content from Document A for shared chunk',
    contentHash: 'hash-shared-a',
    generation: 1,
    activeGeneration: 1,
  })

  provider.registerChunk({
    chunkId: 'chk-unique-a',
    documentId: 'doc-A',
    sourceId: 'src-1',
    sourceTitle: 'Doc A Source',
    canonicalUrl: 'https://example.com/a',
    publisher: 'Pub A',
    sourceType: 'documentation',
    content: 'Content from Document A for unique chunk',
    contentHash: 'hash-unique-a',
    generation: 1,
    activeGeneration: 1,
  })

  // Setup Document B (active gen 1)
  provider.registerChunk({
    chunkId: 'chk-shared',
    documentId: 'doc-B',
    sourceId: 'src-2',
    sourceTitle: 'Doc B Source',
    canonicalUrl: 'https://example.com/b',
    publisher: 'Pub B',
    sourceType: 'documentation',
    content: 'Content from Document B for shared chunk',
    contentHash: 'hash-shared-b',
    generation: 1,
    activeGeneration: 1,
  })

  provider.registerChunk({
    chunkId: 'chk-solo-b',
    documentId: 'doc-B',
    sourceId: 'src-2',
    sourceTitle: 'Doc B Source',
    canonicalUrl: 'https://example.com/b',
    publisher: 'Pub B',
    sourceType: 'documentation',
    content: 'Content from Document B solo',
    contentHash: 'hash-solo-b',
    generation: 1,
    activeGeneration: 1,
  })

  // Setup Document C (active gen 2, old gen 1 is inactive)
  provider.registerChunk({
    chunkId: 'chk-c-active',
    documentId: 'doc-C',
    sourceId: 'src-3',
    sourceTitle: 'Doc C Source',
    canonicalUrl: 'https://example.com/c',
    publisher: 'Pub C',
    sourceType: 'documentation',
    content: 'Active gen 2 content for Doc C',
    contentHash: 'hash-c-active',
    generation: 2,
    activeGeneration: 2,
  })

  provider.registerChunk({
    chunkId: 'chk-c-old',
    documentId: 'doc-C',
    sourceId: 'src-3',
    sourceTitle: 'Doc C Source',
    canonicalUrl: 'https://example.com/c',
    publisher: 'Pub C',
    sourceType: 'documentation',
    content: 'Stale gen 1 content for Doc C',
    contentHash: 'hash-c-old',
    generation: 1,
    activeGeneration: 2, // inactive!
  })

  // Scenario 1: Valid documentId and valid matching chunk
  const s1 = await provider.hydrateChunks([
    { id: 'doc-A:chk-unique-a:g1', score: 0.95, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a' } },
  ])
  assert.equal(s1.length, 1)
  assert.equal(s1[0].chunkId, 'chk-unique-a')
  assert.equal(s1[0].documentId, 'doc-A')

  // Scenario 2: Missing documentId, with exactly one matching canonical chunk (unambiguous legacy)
  const s2 = await provider.hydrateChunks([
    { id: 'chk-solo-b', score: 0.9 }, // No metadata at all
  ])
  assert.equal(s2.length, 1)
  assert.equal(s2[0].chunkId, 'chk-solo-b')
  assert.equal(s2[0].documentId, 'doc-B')

  // Scenario 3: Missing documentId, with multiple matching canonical chunks (ambiguous legacy rejected)
  const s3 = await provider.hydrateChunks([
    { id: 'chk-shared', score: 0.9 }, // No metadata, both doc-A and doc-B have chk-shared
  ])
  assert.equal(s3.length, 0, 'Ambiguous legacy chunks without documentId must be dropped')

  // Scenario 4: Invalid documentId format (e.g. number, boolean, object)
  const s4 = await provider.hydrateChunks([
    { id: 'chk-solo-b', score: 0.9, metadata: { documentId: 12345 as any, chunkId: 'chk-solo-b' } },
  ])
  assert.equal(s4.length, 0, 'Invalid documentId format must never fall back to legacy global lookup')

  // Scenario 5: Empty documentId ("" or "   ")
  const s5 = await provider.hydrateChunks([
    { id: 'chk-solo-b', score: 0.9, metadata: { documentId: '', chunkId: 'chk-solo-b' } },
    { id: 'chk-solo-b', score: 0.9, metadata: { documentId: '   ', chunkId: 'chk-solo-b' } },
  ])
  assert.equal(s5.length, 0, 'Empty or whitespace documentId must never fall back to legacy global lookup')

  // Scenario 6: Unknown documentId ("doc-unknown")
  const s6 = await provider.hydrateChunks([
    { id: 'chk-solo-b', score: 0.9, metadata: { documentId: 'doc-unknown', chunkId: 'chk-solo-b' } },
  ])
  assert.equal(s6.length, 0, 'Unknown documentId must return empty without fallback')

  // Scenario 7: Existing document ID with no matching chunk
  const s7 = await provider.hydrateChunks([
    { id: 'chk-nonexistent', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-nonexistent' } },
  ])
  assert.equal(s7.length, 0, 'Non-existent chunk in existing document must return empty')

  // Scenario 8: Stale document ID after document replacement (e.g. document deleted/stale)
  provider.registerChunk({
    chunkId: 'chk-del',
    documentId: 'doc-failed',
    sourceId: 'src-failed',
    sourceTitle: 'Failed Doc',
    canonicalUrl: 'https://example.com/fail',
    publisher: 'Pub',
    sourceType: 'documentation',
    content: 'Failed doc content',
    contentHash: 'hash-fail',
    generation: 1,
    activeGeneration: 1,
    ingestionStatus: 'failed', // not completed!
  })
  const s8 = await provider.hydrateChunks([
    { id: 'chk-del', score: 0.9, metadata: { documentId: 'doc-failed', chunkId: 'chk-del' } },
  ])
  assert.equal(s8.length, 0, 'Incomplete/failed document must not be hydrated')

  // Scenario 9: Valid document ID with a chunk from a different document
  const s9 = await provider.hydrateChunks([
    // chk-solo-b belongs to doc-B, but metadata claims doc-A
    { id: 'chk-solo-b', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-solo-b' } },
  ])
  assert.equal(s9.length, 0, 'Chunk requested under incorrect document ID must not hydrate')

  // Scenario 10: Duplicate canonical chunk IDs across documents
  const s10 = await provider.hydrateChunks([
    { id: 'doc-A:chk-shared:g1', score: 0.95, metadata: { documentId: 'doc-A', chunkId: 'chk-shared' } },
    { id: 'doc-B:chk-shared:g1', score: 0.90, metadata: { documentId: 'doc-B', chunkId: 'chk-shared' } },
  ])
  assert.equal(s10.length, 2)
  assert.equal(s10[0].documentId, 'doc-A')
  assert.equal(s10[0].content, 'Content from Document A for shared chunk')
  assert.equal(s10[1].documentId, 'doc-B')
  assert.equal(s10[1].content, 'Content from Document B for shared chunk')

  // Scenario 11: Missing canonical chunk metadata (inferred from vector ID)
  // 11a: Short ID with document prefix
  const s11a = await provider.hydrateChunks([
    { id: 'doc-A:chk-unique-a:g1', score: 0.9 }, // no metadata, parsed from ID
  ])
  assert.equal(s11a.length, 1)
  assert.equal(s11a[0].chunkId, 'chk-unique-a')
  assert.equal(s11a[0].documentId, 'doc-A')

  // 11b: Compact hashed ID without metadata.chunkId -> cannot infer canonical chunk, must drop safely
  const s11b = await provider.hydrateChunks([
    { id: 'doc-A.h-12345678:g1', score: 0.9 },
  ])
  assert.equal(s11b.length, 0, 'Compact ID without chunk metadata cannot match canonical chunk and must be dropped')

  // Scenario 12: Malformed generation metadata
  const s12 = await provider.hydrateChunks([
    { id: 'doc-A:chk-unique-a:g1', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a', generation: -1 } },
    { id: 'doc-A:chk-unique-a:g1', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a', generation: 0 } },
    { id: 'doc-A:chk-unique-a:g1', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a', generation: 1.5 } },
    { id: 'doc-A:chk-unique-a:g1', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a', generation: 'one' as any } },
    { id: 'doc-A:chk-unique-a:g1', score: 0.9, metadata: { documentId: 'doc-A', chunkId: 'chk-unique-a', generation: NaN } },
  ])
  assert.equal(s12.length, 0, 'Malformed generation metadata must be rejected')

  // Scenario 13: Old-generation vector returned after a newer generation is published
  // 13a: Chunk is from old inactive generation in D1 (generation 1 while active is 2)
  const s13a = await provider.hydrateChunks([
    { id: 'doc-C:chk-c-old:g1', score: 0.9, metadata: { documentId: 'doc-C', chunkId: 'chk-c-old', generation: 1 } },
  ])
  assert.equal(s13a.length, 0, 'Old-generation chunk filtered by active_generation in D1 must not hydrate')

  // 13b: Vector claims generation 1, but D1 chunk was updated to active generation 2
  const s13b = await provider.hydrateChunks([
    { id: 'doc-C:chk-c-active:g1', score: 0.9, metadata: { documentId: 'doc-C', chunkId: 'chk-c-active', generation: 1 } },
  ])
  assert.equal(s13b.length, 0, 'Vector with stale generation metadata must not hydrate active generation chunk')

  // Scenario 13c: Vector with matching active generation 2 hydrates successfully
  const s13c = await provider.hydrateChunks([
    { id: 'doc-C:chk-c-active:g2', score: 0.9, metadata: { documentId: 'doc-C', chunkId: 'chk-c-active', generation: 2 } },
  ])
  assert.equal(s13c.length, 1)
  assert.equal(s13c[0].chunkId, 'chk-c-active')
  assert.equal(s13c[0].content, 'Active gen 2 content for Doc C')

  // Phase 4.2.6.9 Scenario 14: Vector ID gen 1, D1 row gen 2, no metadata gen -> reject
  const s14 = await provider.hydrateChunks([
    { id: 'doc-C:chk-c-active:g1', score: 0.9 }, // Vector encodes gen 1, but D1 chunk is gen 2
  ])
  assert.equal(s14.length, 0, 'Vector ID gen 1 must not hydrate D1 row at gen 2 when metadata is absent')

  // Phase 4.2.6.9 Scenario 15: Vector ID gen 2, D1 row gen 2, no metadata gen -> accept
  const s15 = await provider.hydrateChunks([
    { id: 'doc-C:chk-c-active:g2', score: 0.9 }, // Vector encodes gen 2, D1 chunk is gen 2
  ])
  assert.equal(s15.length, 1, 'Vector ID gen 2 matching D1 row gen 2 must be accepted without metadata')
  assert.equal(s15[0].chunkId, 'chk-c-active')
  assert.equal(s15[0].content, 'Active gen 2 content for Doc C')

  // Phase 4.2.6.9 Scenario 16: Metadata gen 1, vector ID gen 2 contradiction -> reject
  const s16 = await provider.hydrateChunks([
    {
      id: 'doc-C:chk-c-active:g2',
      score: 0.9,
      metadata: { documentId: 'doc-C', chunkId: 'chk-c-active', generation: 1 },
    },
  ])
  assert.equal(s16.length, 0, 'Contradiction between metadata generation (1) and vector ID generation (2) must be rejected')

  // Phase 4.2.6.9 Scenario 17: Invalid generation suffixes on vector IDs (:g0, :g-1, :g1.5, :gabc) -> reject
  const s17 = await provider.hydrateChunks([
    { id: 'doc-A:chk-unique-a:g0', score: 0.9 },
    { id: 'doc-A:chk-unique-a:g-1', score: 0.9 },
    { id: 'doc-A:chk-unique-a:g1.5', score: 0.9 },
    { id: 'doc-A:chk-unique-a:gabc', score: 0.9 },
    { id: 'chk-solo-b:g0', score: 0.9 },
    { id: 'chk-solo-b:g-1', score: 0.9 },
    { id: 'chk-solo-b:gabc', score: 0.9 },
  ])
  assert.equal(s17.length, 0, 'Invalid generation suffixes must fail closed and must not fall back to legacy bare ID lookup')

  // Phase 4.2.6.9 Scenario 18: Genuinely legacy bare IDs retain safe behavior
  // 18a: Unambiguous bare ID without metadata hydrates successfully
  const s18a = await provider.hydrateChunks([
    { id: 'chk-solo-b', score: 0.9 },
  ])
  assert.equal(s18a.length, 1, 'Unambiguous legacy bare ID must hydrate successfully')
  assert.equal(s18a[0].chunkId, 'chk-solo-b')

  // 18b: Ambiguous bare ID across documents is safely rejected
  const s18b = await provider.hydrateChunks([
    { id: 'chk-shared', score: 0.9 },
  ])
  assert.equal(s18b.length, 0, 'Ambiguous legacy bare ID without documentId metadata must be rejected')

  // Phase 4.2.6.12 Scenario 19: Unsafe integer generation numbers (> Number.MAX_SAFE_INTEGER) and malformed colon structures
  const s19a = parseVectorRecordId('doc:extra:colon:g1')
  assert.equal(s19a.isMalformed, true, 'Multiple colons in short ID must be flagged as malformed')

  const s19b = parseVectorRecordId(':leading:g1')
  assert.equal(s19b.isMalformed, true, 'Leading colon must be flagged as malformed')

  const s19c = parseVectorRecordId('trailing::g1')
  assert.equal(s19c.isMalformed, true, 'Trailing colon must be flagged as malformed')

  const s19d = parseVectorRecordId('doc-A:chk-1:g999999999999999999999999999999999999999')
  assert.equal(s19d.isMalformed, true, 'Unsafe integer generation (> MAX_SAFE_INTEGER) must be flagged as malformed')

  const s19e = await provider.hydrateChunks([
    { id: 'doc-A:chk-unique-a:g999999999999999999999999999999999999999', score: 0.9 },
    { id: 'doc:extra:colon:chk-unique-a:g1', score: 0.9 },
  ])
  assert.equal(s19e.length, 0, 'Malformed vector IDs must fail closed during hydration')

  // Phase 4.2.6.12 Scenario 20: Colon in documentId partitioned into compact hash; compact IDs require canonical metadata.chunkId
  const compactIdWithColons = buildVectorRecordId('chk-1', 1, 'doc:with:colons')
  assert.ok(compactIdWithColons.includes('.h-'), 'documentId with colons must be partitioned into compact hash format')

  const s20a = await provider.hydrateChunks([
    { id: compactIdWithColons, score: 0.9 }, // Missing metadata.chunkId
  ])
  assert.equal(s20a.length, 0, 'Compact hashed ID without canonical metadata.chunkId must be safely dropped')
})

test('Phase 4.2.6.12: D1ChunkHydrationProvider real integration against Miniflare D1 database binding', async () => {
  const miniflare = await import('miniflare')
  const mf = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: true,
    script: '',
    d1Databases: { DB: 'disposable-hydration-db' }
  }))

  try {
    const db = await mf.getD1Database('DB')

    function splitStatements(sql: string): string[] {
      return sql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => {
          const withoutComments = s.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
          return withoutComments.length > 0
        })
    }

    // Apply baseline migrations 0001 through 0005
    for (const f of [
      '0001_initial_knowledge_base.sql',
      '0002_authentication.sql',
      '0003_ingestion_locks.sql',
      '0004_ingestion_generation_fencing.sql',
      '0005_chunk_composite_primary_key.sql',
    ]) {
      const s = fs.readFileSync(path.resolve(process.cwd(), 'migrations', f), 'utf8')
      const stmts = splitStatements(s)
      await db.batch(stmts.map((stmt) => db.prepare(stmt)))
    }

    // Insert Document Alpha (active generation 2)
    await db.prepare(`
      INSERT INTO documents (
        document_id, source_id, title, canonical_url, publisher, source_type, topics_json, licensing_tier, content_hash, ingestion_status, chunk_count, ingested_at, active_generation
      ) VALUES (
        'doc-alpha', 'src-1', 'Alpha Title', 'https://example.com/alpha', 'Alpha Pub', 'documentation', '["raft"]', 'open', 'h-alpha', 'completed', 2, 1000, 2
      );
    `).run()

    // Chunks for Document Alpha:
    // chk-alpha-active: active gen 2
    // chk-alpha-old: stale gen 1 (inactive!)
    await db.prepare(`
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title, section_hierarchy_json, page_number, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation
      ) VALUES (
        'chk-alpha-active', 'doc-alpha', 'src-1', 'Alpha Title', 'Active Sec', '["Root", "Sec"]', 1, '["raft"]', 'Active Alpha Content', 'h-a-active', 20, 'model', 768, 1000, 2
      );
    `).run()

    await db.prepare(`
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title, section_hierarchy_json, page_number, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation
      ) VALUES (
        'chk-alpha-old', 'doc-alpha', 'src-1', 'Alpha Title', 'Old Sec', '["Root"]', 1, '["raft"]', 'Old Alpha Content', 'h-a-old', 17, 'model', 768, 1000, 1
      );
    `).run()

    // Insert Document Beta (active generation 1)
    await db.prepare(`
      INSERT INTO documents (
        document_id, source_id, title, canonical_url, publisher, source_type, topics_json, licensing_tier, content_hash, ingestion_status, chunk_count, ingested_at, active_generation
      ) VALUES (
        'doc-beta', 'src-2', 'Beta Title', 'https://example.com/beta', 'Beta Pub', 'whitepaper', '["paxos"]', 'open', 'h-beta', 'completed', 1, 1000, 1
      );
    `).run()

    await db.prepare(`
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title, section_hierarchy_json, page_number, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation
      ) VALUES (
        'chk-beta-unique', 'doc-beta', 'src-2', 'Beta Title', 'Beta Sec', '["Root"]', 1, '["paxos"]', 'Beta Unique Content', 'h-b-unique', 19, 'model', 768, 1000, 1
      );
    `).run()

    // Instantiate D1ChunkHydrationProvider with native Miniflare D1 database binding
    const provider = new D1ChunkHydrationProvider({ binding: db })

    // Test Case 1: Hydrate active generation document-scoped vector
    const results1 = await provider.hydrateChunks([
      { id: 'doc-alpha:chk-alpha-active:g2', score: 0.95 },
    ])
    assert.equal(results1.length, 1)
    assert.equal(results1[0].chunkId, 'chk-alpha-active')
    assert.equal(results1[0].documentId, 'doc-alpha')
    assert.equal(results1[0].content, 'Active Alpha Content')
    assert.equal(results1[0].rank, 1)

    // Test Case 2: Inactive old generation vector (c.generation != d.active_generation in D1) must be dropped
    const results2 = await provider.hydrateChunks([
      { id: 'doc-alpha:chk-alpha-old:g1', score: 0.9 },
    ])
    assert.equal(results2.length, 0, 'Inactive generation chunk must be filtered out by D1 SQL query')

    // Test Case 3: Mixed batch preserving exact vector score ranking
    const results3 = await provider.hydrateChunks([
      { id: 'doc-beta:chk-beta-unique:g1', score: 0.99 },
      { id: 'doc-alpha:chk-alpha-active:g2', score: 0.88 },
      { id: 'doc-alpha:chk-alpha-old:g1', score: 0.77 }, // should be dropped
    ])
    assert.equal(results3.length, 2)
    assert.equal(results3[0].chunkId, 'chk-beta-unique')
    assert.equal(results3[0].rank, 1)
    assert.equal(results3[0].score, 0.99)
    assert.equal(results3[1].chunkId, 'chk-alpha-active')
    assert.equal(results3[1].rank, 2)
    assert.equal(results3[1].score, 0.88)
  } finally {
    await mf.dispose()
  }
})

// ============================================================================
// Phase 4.2.6.14 Final Audit: Retained Orphan Vector Retrieval Integrity Tests
// ============================================================================

function makeDeterministicVector(similarity: number, dimensions = 768): number[] {
  const v = new Array(dimensions).fill(0)
  v[0] = similarity
  v[1] = Math.sqrt(Math.max(0, 1 - similarity * similarity))
  return v
}

class FixedQueryEmbeddingProvider implements EmbeddingProvider {
  readonly modelId = 'fixed-model'
  readonly dimensions = 768

  async generateEmbeddings(texts: readonly string[]): Promise<readonly number[][]> {
    return texts.map(() => {
      const v = new Array(768).fill(0)
      v[0] = 1.0
      return v
    })
  }
}

test('Retained orphan vector interference: Proof of recall crowding vulnerability when search topK is limited to user topK', async () => {
  const vectorProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 1. Register 5 high-scoring orphan vectors (superseded generation 1 or absent D1 rows)
  for (let i = 1; i <= 5; i++) {
    const score = 0.95 - (i - 1) * 0.01 // 0.95, 0.94, 0.93, 0.92, 0.91
    vectorProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(score),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
    // In D1, document is either absent or has active_generation = 2
  }

  // 2. Register 5 lower-scoring valid active-generation vectors
  for (let i = 1; i <= 5; i++) {
    const score = 0.85 - (i - 1) * 0.01 // 0.85, 0.84, 0.83, 0.82, 0.81
    vectorProvider.registerRecord(
      `doc-active:chk-act-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-act-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-act-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Architecture Source',
      canonicalUrl: 'https://example.com/active',
      publisher: 'Arca Press',
      sourceType: 'documentation',
      content: `Valid active content for chunk ${i}`,
      contentHash: `hash-act-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  // Direct unmitigated top-5 search: requests topK = 5 directly from Vectorize
  const queryVec = new Array(768).fill(0)
  queryVec[0] = 1.0
  const unmitigatedMatches = await vectorProvider.search(queryVec, { topK: 5 })
  assert.equal(unmitigatedMatches.length, 5)
  // All 5 returned matches are orphans
  assert.ok(unmitigatedMatches.every((m) => m.id.startsWith('doc-orph:')))

  // Hydration discards all 5 orphans because they do not match active generation
  const hydrated = await hydrationProvider.hydrateChunks(unmitigatedMatches)
  assert.equal(hydrated.length, 0, 'All 5 orphan matches are discarded by D1 hydration')

  // Context construction yields 0 chunks to the caller: complete recall outage
  const context = constructRetrievalContext(hydrated, { query: 'test unmitigated query', topK: 5, minScore: 0.5 })
  assert.equal(context.selectedChunks.length, 0, 'Unmitigated retrieval yields 0 results despite 5 valid chunks existing')
})

test('Bounded adaptive over-fetching: Round 1 over-fetching restores full recall against topK orphan crowding', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 5 high-scoring orphan vectors (0.95 down to 0.91)
  for (let i = 1; i <= 5; i++) {
    const score = 0.95 - (i - 1) * 0.01
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(score),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 5 lower-scoring valid active-generation vectors (0.85 down to 0.81)
  for (let i = 1; i <= 5; i++) {
    const score = 0.85 - (i - 1) * 0.01
    vectorSearchProvider.registerRecord(
      `doc-active:chk-act-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-act-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-act-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Architecture Source',
      canonicalUrl: 'https://example.com/active',
      publisher: 'Arca Press',
      sourceType: 'documentation',
      content: `Valid active content for chunk ${i}`,
      contentHash: `hash-act-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // User requests topK = 5
  const result = await retriever.retrieve({
    query: 'architecture patterns for distributed consensus',
    topK: 5,
  })

  // Full recall restored in Round 1: exactly 5 valid active chunks selected
  assert.equal(result.selectedCount, 5)
  assert.equal(result.chunks.length, 5)
  assert.equal(result.citations.length, 5)
  assert.equal(result.hydratedCount, 5)
  assert.equal(result.totalMatches, 10) // 5 orphans + 5 active vectors fetched in initial pool

  // Verify none of the selected chunks are orphans
  for (const chunk of result.chunks) {
    assert.equal(chunk.documentId, 'doc-active')
    assert.ok(chunk.chunkId.startsWith('chk-act-'))
  }
})

test('Bounded adaptive over-fetching: Round 2 conditional expansion recovers recall when orphans exceed initial fetch pool', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 20 high-scoring orphan vectors (0.99 down to 0.80)
  for (let i = 1; i <= 20; i++) {
    const score = 0.99 - (i - 1) * 0.01
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(score),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 5 valid active vectors ranked 21..25 (0.79 down to 0.75)
  for (let i = 1; i <= 5; i++) {
    const score = 0.79 - (i - 1) * 0.01
    vectorSearchProvider.registerRecord(
      `doc-active:chk-act-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-act-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-act-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Architecture Source',
      canonicalUrl: 'https://example.com/active',
      publisher: 'Arca Press',
      sourceType: 'documentation',
      content: `Deeply ranked active content ${i}`,
      contentHash: `hash-deep-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  let searchInvocationCount = 0
  const originalSearch = vectorSearchProvider.search.bind(vectorSearchProvider)
  vectorSearchProvider.search = async (vec, opts) => {
    searchInvocationCount++
    return originalSearch(vec, opts)
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // User requests topK = 5.
  // Initial fetch fetches 15 (all 15 are orphans).
  // Round 2 triggers expansion to 100, discovering the 5 valid active chunks.
  const result = await retriever.retrieve({
    query: 'deeply crowded architecture query',
    topK: 5,
  })

  assert.equal(searchInvocationCount, 2, 'Exactly 2 search queries dispatched (Round 1 + Round 2)')
  assert.equal(result.selectedCount, 5, 'All 5 requested active chunks recovered')
  assert.equal(result.chunks.length, 5)
  assert.equal(result.totalMatches, 25) // All 25 vectors in index discovered
  assert.equal(result.hydratedCount, 5)

  for (let i = 0; i < 5; i++) {
    assert.equal(result.chunks[i]?.chunkId, `chk-act-${i + 1}`)
    assert.equal(result.chunks[i]?.rank, i + 1)
  }
})

test('Strict query budget bounding: Retained orphans exceeding 100-vector ceiling fail closed without hanging or infinite loop', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 110 high-scoring orphan vectors (all absent from D1)
  for (let i = 1; i <= 110; i++) {
    const score = 0.99 - (i - 1) * 0.003
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(score),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 5 valid active vectors buried beyond rank 100
  for (let i = 1; i <= 5; i++) {
    const score = 0.50 - (i - 1) * 0.01
    vectorSearchProvider.registerRecord(
      `doc-active:chk-act-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-act-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-act-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Buried Active Source',
      canonicalUrl: 'https://example.com/buried',
      publisher: 'Arca Press',
      sourceType: 'documentation',
      content: `Buried active content ${i}`,
      contentHash: `hash-buried-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  let searchCalls = 0
  const originalSearch = vectorSearchProvider.search.bind(vectorSearchProvider)
  vectorSearchProvider.search = async (vec, opts) => {
    searchCalls++
    return originalSearch(vec, opts)
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const result = await retriever.retrieve({
    query: 'query against overwhelmingly orphaned index',
    topK: 5,
  })

  // Verify strict bounded query budget: exactly 2 queries executed (initial pool 15 + max budget 100)
  assert.equal(searchCalls, 2, 'Retriever must never exceed 2 queries (strict query budget bound)')
  assert.equal(result.totalMatches, 100, 'Max query budget clamped at 100 candidates')
  assert.equal(result.hydratedCount, 0, 'No active chunks found within top 100 candidates')
  assert.equal(result.selectedCount, 0)
  assert.equal(result.chunks.length, 0)
  assert.equal(result.citations.length, 0)
  // Verified: fails closed safely without hanging, crashing, or looping
})

test('Rank order preservation and continuous ranking across adaptive rounds', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 3 high-scoring orphans (0.98, 0.96, 0.94)
  for (let i = 1; i <= 3; i++) {
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(0.98 - (i - 1) * 0.02),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 2 active chunks in Round 1 pool (scores 0.92, 0.90)
  for (let i = 1; i <= 2; i++) {
    const score = 0.92 - (i - 1) * 0.02
    vectorSearchProvider.registerRecord(
      `doc-active:chk-r1-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-r1-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-r1-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Source R1',
      canonicalUrl: 'https://example.com/r1',
      publisher: 'Arca',
      sourceType: 'documentation',
      content: `R1 active content ${i}`,
      contentHash: `hash-r1-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  // 10 more orphans filling up the rest of the initial 15-batch
  for (let i = 4; i <= 13; i++) {
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(0.88 - (i - 4) * 0.01),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 3 active chunks discovered in Round 2 (scores 0.76, 0.74, 0.72)
  for (let i = 1; i <= 3; i++) {
    const score = 0.76 - (i - 1) * 0.02
    vectorSearchProvider.registerRecord(
      `doc-active:chk-r2-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-r2-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-r2-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Source R2',
      canonicalUrl: 'https://example.com/r2',
      publisher: 'Arca',
      sourceType: 'documentation',
      content: `R2 active content ${i}`,
      contentHash: `hash-r2-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // User requests topK = 5
  const result = await retriever.retrieve({
    query: 'multi-round rank order query',
    topK: 5,
  })

  assert.equal(result.chunks.length, 5)

  // Verify strict descending score order
  for (let i = 0; i < result.chunks.length - 1; i++) {
    assert.ok(
      result.chunks[i]!.score >= result.chunks[i + 1]!.score,
      `Chunk at rank ${i + 1} score (${result.chunks[i]!.score}) must be >= chunk at rank ${i + 2} score (${result.chunks[i + 1]!.score})`
    )
  }

  // Verify contiguous ranks (1, 2, 3, 4, 5)
  assert.deepEqual(
    result.chunks.map((c) => c.rank),
    [1, 2, 3, 4, 5]
  )
  assert.equal(result.chunks[0]?.chunkId, 'chk-r1-1')
  assert.equal(result.chunks[1]?.chunkId, 'chk-r1-2')
  assert.equal(result.chunks[2]?.chunkId, 'chk-r2-1')
  assert.equal(result.chunks[3]?.chunkId, 'chk-r2-2')
  assert.equal(result.chunks[4]?.chunkId, 'chk-r2-3')
})

test('Context construction respects topK limit even when over-fetching yields excess valid candidates', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 15 valid active chunks in index
  for (let i = 1; i <= 15; i++) {
    const score = 0.95 - (i - 1) * 0.02
    vectorSearchProvider.registerRecord(
      `doc-active:chk-${i}:g2`,
      makeDeterministicVector(score),
      { chunkId: `chk-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-${i}`,
      documentId: 'doc-active',
      sourceId: `src-${i % 3}`, // 3 distinct sources
      sourceTitle: `Source ${i % 3}`,
      canonicalUrl: `https://example.com/src-${i % 3}`,
      publisher: 'Arca',
      sourceType: 'documentation',
      content: `Valid content chunk ${i}`,
      contentHash: `hash-valid-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // User requests topK = 3
  const result = await retriever.retrieve({
    query: 'query with excess valid candidates',
    topK: 3,
  })

  assert.equal(result.hydratedCount, 15, 'All 15 initial pool candidates were hydrated')
  assert.equal(result.selectedCount, 3, 'Exactly topK = 3 chunks selected into context')
  assert.equal(result.chunks.length, 3)
  assert.equal(result.citations.length, 3)
})

test('Round 2 expansion does NOT trigger when Vectorize returns fewer matches than initialFetchK (exhausted index)', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // Register only 5 total vectors in the index (3 orphans, 2 active)
  for (let i = 1; i <= 3; i++) {
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(0.95 - (i - 1) * 0.01),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  for (let i = 1; i <= 2; i++) {
    vectorSearchProvider.registerRecord(
      `doc-active:chk-act-${i}:g2`,
      makeDeterministicVector(0.85 - (i - 1) * 0.01),
      { chunkId: `chk-act-${i}`, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: `chk-act-${i}`,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Source',
      canonicalUrl: 'https://example.com/act',
      publisher: 'Arca',
      sourceType: 'documentation',
      content: `Active content ${i}`,
      contentHash: `hash-act-${i}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  let searchInvocationCount = 0
  const originalSearch = vectorSearchProvider.search.bind(vectorSearchProvider)
  vectorSearchProvider.search = async (vec, opts) => {
    searchInvocationCount++
    return originalSearch(vec, opts)
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  // User requests topK = 5. initialFetchK = 15. Vectorize returns 5 matches (< 15).
  // Hydrated valid count is 2 (< 5).
  // Because matches.length (5) < initialFetchK (15), the index is exhausted. Round 2 MUST NOT trigger.
  const result = await retriever.retrieve({
    query: 'query against small exhausted index',
    topK: 5,
  })

  assert.equal(searchInvocationCount, 1, 'Only 1 search query dispatched because index was exhausted in Round 1')
  assert.equal(result.totalMatches, 5)
  assert.equal(result.hydratedCount, 2)
  assert.equal(result.selectedCount, 2)
  assert.equal(result.chunks.length, 2)
})

test('Deterministic chunkId tie-breaking when candidate scores across rounds are identical', async () => {
  const embeddingProvider = new FixedQueryEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // 15 high-scoring orphans (0.95)
  for (let i = 1; i <= 15; i++) {
    vectorSearchProvider.registerRecord(
      `doc-orph:chk-${i}:g1`,
      makeDeterministicVector(0.95),
      { chunkId: `chk-${i}`, documentId: 'doc-orph', generation: 1 }
    )
  }

  // 3 valid active chunks with identical scores (0.80) but distinct chunk IDs
  const chunkIds = ['chk-z-final', 'chk-a-initial', 'chk-m-middle']
  for (const cid of chunkIds) {
    vectorSearchProvider.registerRecord(
      `doc-active:${cid}:g2`,
      makeDeterministicVector(0.80),
      { chunkId: cid, documentId: 'doc-active', generation: 2 }
    )
    hydrationProvider.registerChunk({
      chunkId: cid,
      documentId: 'doc-active',
      sourceId: 'src-active',
      sourceTitle: 'Active Source',
      canonicalUrl: 'https://example.com/act',
      publisher: 'Arca',
      sourceType: 'documentation',
      content: `Content for ${cid}`,
      contentHash: `hash-${cid}`,
      generation: 2,
      activeGeneration: 2,
    })
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const result = await retriever.retrieve({
    query: 'identical scores query',
    topK: 5,
  })

  assert.equal(result.chunks.length, 3)
  // Verify deterministic chunkId alphabetical tie-break
  assert.equal(result.chunks[0]?.chunkId, 'chk-a-initial')
  assert.equal(result.chunks[1]?.chunkId, 'chk-m-middle')
  assert.equal(result.chunks[2]?.chunkId, 'chk-z-final')
})
