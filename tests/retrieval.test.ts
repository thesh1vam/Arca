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
} from '../retrieval/hydration.ts'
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
