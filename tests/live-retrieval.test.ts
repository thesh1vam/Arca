/**
 * Arca Live Retrieval Evaluation Unit & Regression Tests (Phase 10.2)
 *
 * Verifies:
 * - Dataset schema compliance of ARCA_AUGMENTED_EVALUATION_DATASET (50 queries)
 * - Augmented queries ground truth and unanswerable status
 * - Live runner candidate ranking, reciprocal rank, and Hit@3 logic with deterministic mock providers
 * - Component timing recording and direct total latency computation
 * - Threshold sweep calculation accuracy
 * - Score distribution statistical calculations (min, max, mean, p50, p95)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ARCA_AUGMENTED_EVALUATION_DATASET,
  ARCA_AUGMENTED_QUERIES,
  ARCA_PROPOSED_HARDENING_QUERIES,
} from '../evaluation/augmented-dataset.ts'
import { runLiveRetrievalEvaluation } from '../evaluation/live-runner.ts'
import { evalDatasetSchema, evalQuerySchema } from '../validation/evaluation.ts'
import type { InfrastructureProviders } from '../generation/env.ts'
import type { EmbeddingProvider } from '../ingestion/embeddings.ts'
import type {
  ChunkHydrationProvider,
  VectorSearchMatch,
  VectorSearchProvider,
} from '../retrieval/types.ts'

test('ARCA_AUGMENTED_EVALUATION_DATASET satisfies evaluation schemas and maintains 100% corpus coverage', () => {
  // Validate entire dataset with Zod
  const validated = evalDatasetSchema.parse(ARCA_AUGMENTED_EVALUATION_DATASET)
  assert.equal(validated.queries.length, 50)
  assert.equal(validated.corpusSummary.chunksCount, 16)

  // Verify answerable vs unanswerable breakdown
  const answerable = ARCA_AUGMENTED_QUERIES.filter((q) => !q.isUnanswerable)
  const unanswerable = ARCA_AUGMENTED_QUERIES.filter((q) => q.isUnanswerable)
  assert.equal(answerable.length, 40) // 35 core + 5 paraphrases
  assert.equal(unanswerable.length, 10) // 5 core + 5 hard distractors

  // Verify all 16 corpus chunks are covered across answerable queries
  const coveredChunks = new Set<string>()
  for (const q of answerable) {
    for (const id of q.expectedChunkIds) {
      coveredChunks.add(id)
    }
  }
  for (const chunkId of ARCA_AUGMENTED_EVALUATION_DATASET.corpusSummary.chunkIds) {
    assert.ok(coveredChunks.has(chunkId), `Chunk ${chunkId} must be covered by dataset`)
  }
})

test('Augmented and proposed hardening queries have verified rationale and distinct non-empty IDs', () => {
  const ids = new Set<string>()
  for (const q of [...ARCA_AUGMENTED_QUERIES, ...ARCA_PROPOSED_HARDENING_QUERIES]) {
    assert.ok(!ids.has(q.id), `Duplicate query ID found: ${q.id}`)
    ids.add(q.id)

    const parsed = evalQuerySchema.parse(q)
    assert.ok(parsed.rationale.length >= 10)
    if (parsed.isUnanswerable) {
      assert.equal(parsed.expectedChunkIds.length, 0)
    } else {
      assert.ok(parsed.expectedChunkIds.length > 0)
    }
  }
})

test('runLiveRetrievalEvaluation preserves raw candidates and computes accurate threshold sweeps with mock providers', async () => {
  // Create deterministic mock providers
  const mockEmbeddingProvider: EmbeddingProvider = {
    modelId: '@cf/baai/bge-base-en-v1.5',
    dimensions: 768,
    async generateEmbeddings(texts: readonly string[]) {
      return texts.map(() => new Array(768).fill(0.1))
    },
  }

  const mockVectorSearchProvider: VectorSearchProvider = {
    async search(_vector, options) {
      const topK = options?.topK ?? 16
      const matches: VectorSearchMatch[] = [
        {
          id: 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466',
          score: 0.85,
        },
        {
          id: 'chk-raft-consensus-2014-state-transitions-server-roles-29e96af6',
          score: 0.75,
        },
        {
          id: 'chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c',
          score: 0.65,
        },
      ]
      return matches.slice(0, topK)
    },
  }

  const mockHydrationProvider: ChunkHydrationProvider = {
    async hydrateChunks(matches) {
      return matches.map((m, idx) => ({
        chunkId: m.id,
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Mock Source',
        sectionTitle: 'Mock Section',
        sectionHierarchy: ['Section'],
        pageNumber: 1,
        topics: ['distributed-data'],
        content: `Content for ${m.id}`,
        contentHash: `hash-${m.id}`,
        tokenCount: 100,
        charCount: 400,
        rank: idx + 1,
        score: m.score,
        documentTitle: 'Mock Doc',
        canonicalUrl: 'https://example.com',
        publisher: 'Test Publisher',
        sourceType: 'paper' as const,
        licensingTier: 'academic_fair_use' as const,
      }))
    },
  }

  const mockProviders: InfrastructureProviders = {
    embeddingProvider: mockEmbeddingProvider as any,
    vectorSearchProvider: mockVectorSearchProvider as any,
    hydrationProvider: mockHydrationProvider as any,
    generationProvider: {} as any,
    retriever: {} as any,
  }

  // Evaluate on a mini dataset of 2 queries (1 answerable, 1 unanswerable)
  const miniDataset = {
    name: 'mini-test',
    version: '1.0.0',
    description: 'Mini test dataset',
    corpusSummary: ARCA_AUGMENTED_EVALUATION_DATASET.corpusSummary,
    queries: [
      ARCA_AUGMENTED_QUERIES[0]!, // eval-01 (expected: dynamo partitioning)
      ARCA_AUGMENTED_QUERIES[35]!, // eval-36 (unanswerable)
    ],
  }

  const report = await runLiveRetrievalEvaluation({
    providers: mockProviders,
    dataset: miniDataset,
    topK: 3,
    productionMinScore: 0.50,
  })

  assert.equal(report.metrics.totalQueries, 2)
  assert.equal(report.metrics.answerableQueries, 1)
  assert.equal(report.metrics.unanswerableQueries, 1)

  // Query 1 (eval-01) should be a Hit at rank 1 with score 0.85
  const q1 = report.queryResults[0]!
  assert.equal(q1.queryId, 'eval-01')
  assert.equal(q1.firstRelevantRank, 1)
  assert.equal(q1.hitAt3, true)
  assert.equal(q1.reciprocalRank, 1.0)
  assert.equal(q1.topRawScore, 0.85)
  assert.equal(q1.rawCandidates.length, 3)

  // Query 2 (eval-36) has raw candidates with score 0.85, so at threshold 0.50 it has candidates
  const q2 = report.queryResults[1]!
  assert.equal(q2.queryId, 'eval-36')
  assert.equal(q2.isUnanswerable, true)
  assert.equal(q2.firstRelevantRank, null)
  assert.equal(q2.hitAt3, false) // False positive because raw candidates were returned

  // Timings must be recorded and positive
  assert.ok(q1.timings.totalRetrievalMs >= 0)
  assert.ok(q1.timings.embeddingMs >= 0)
  assert.ok(q1.timings.vectorizeMs >= 0)
  assert.ok(q1.timings.hydrationMs >= 0)
  assert.ok(q1.timings.contextMs >= 0)

  // Score distribution statistics check
  assert.equal(report.scoreDistributions.answerableTopScores.count, 1)
  assert.equal(report.scoreDistributions.answerableTopScores.min, 0.85)
  assert.equal(report.scoreDistributions.unanswerableTopScores.count, 1)
  assert.equal(report.scoreDistributions.unanswerableTopScores.max, 0.85)

  // Threshold sweep check: at threshold 0.80, q2 has top candidate 0.85 >= 0.80 -> 1 false positive
  // At threshold 0.90, q2 has no candidates >= 0.90 -> 0 false positives
  const sweepAt80 = report.thresholdSweep.find((s) => s.threshold === 0.80)
  assert.ok(sweepAt80)
  assert.equal(sweepAt80.falsePositivesCount, 1)

  const sweepAt85 = report.thresholdSweep.find((s) => s.threshold === 0.85)
  assert.ok(sweepAt85)
  assert.equal(sweepAt85.falsePositivesCount, 1) // candidate score is 0.85
})

test('deriveQueryScope safely extracts sources and falls back on generic queries', async () => {
  const { deriveQueryScope, runScopingComparison } = await import('../evaluation/scoping.ts')

  // Explicit keyword matches
  assert.deepEqual(deriveQueryScope('What is Dynamo consistent hashing?'), [
    'src-amazon-dynamo-2007',
  ])
  assert.deepEqual(deriveQueryScope('How does Kafka handle zero-copy transfer?'), [
    'src-apache-kafka-design-docs',
  ])
  assert.deepEqual(deriveQueryScope('How does Raft leader election work?'), [
    'src-raft-ongaro-2014',
  ])
  assert.deepEqual(deriveQueryScope('Why choose B-trees over LSM-trees in DDIA?'), [
    'src-ddia-kleppmann-2017',
  ])

  // Multi-source detection
  const multi = deriveQueryScope(
    'Comparing consistent hashing ring vs monotonic partitioned commit logs'
  )
  assert.ok(multi)
  assert.ok(multi.includes('src-amazon-dynamo-2007'))
  assert.ok(multi.includes('src-apache-kafka-design-docs'))

  // Safe fallback to unscoped (returns null) on abstract or out-of-domain queries
  assert.equal(deriveQueryScope('What distinct operational states exist?'), null)
  assert.equal(deriveQueryScope('How does Paxos Synod assign ballot numbers?'), null)

  // Full 50-query scoping comparison verification
  const scopingReport = runScopingComparison()
  assert.equal(scopingReport.totalQueries, 50)
  assert.equal(scopingReport.baseline.hitRateAt3, 1.0)
  assert.equal(scopingReport.baseline.mrr, 0.9625)

  // Query-derived scoping causes 7 false negatives on answerable queries
  assert.equal(scopingReport.queryDerived.fallbackCount, 16)
  assert.equal(scopingReport.queryDerived.fallbackRate, 0.32)
  assert.equal(scopingReport.queryDerived.falseNegativesCount, 7)
  assert.equal(scopingReport.queryDerived.hitRateAt3, 0.825)
  assert.equal(scopingReport.queryDerived.mrr, 0.8125)
})

