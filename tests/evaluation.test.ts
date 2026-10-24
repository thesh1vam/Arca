/**
 * Arca Evaluation Unit & Integration Tests (Phase 10.1)
 *
 * Verifies:
 * - Mathematical accuracy of Hit Rate@K and Mean Reciprocal Rank (MRR) formulas
 * - Handling of empty retrieved results and unanswerable queries
 * - Schema validation for evaluation datasets, queries, and malformed entries
 * - 100% coverage of the 16 verified corpus chunks across dataset queries
 * - Determinism and repeatability of the offline evaluation harness
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculateHitAtK,
  calculateReciprocalRank,
  computeAggregateMetrics,
  findFirstRelevantRank,
} from '../evaluation/metrics.ts'
import {
  ARCA_EVALUATION_DATASET,
  ARCA_EVALUATION_QUERIES,
  VERIFIED_CORPUS_CHUNK_IDS,
} from '../evaluation/dataset.ts'
import {
  createDeterministicCorpusRetriever,
  getVerifiedCorpusChunks,
} from '../evaluation/corpus.ts'
import { runEvaluation } from '../evaluation/harness.ts'
import {
  evalDatasetSchema,
  evalQuerySchema,
  evaluationReportSchema,
} from '../validation/evaluation.ts'
import type { QueryEvalResult } from '../evaluation/types.ts'

// ============================================================================
// 1. METRIC CALCULATION TESTS
// ============================================================================

test('calculateHitAtK correctly evaluates top-K boundaries and multi-label relevance', () => {
  const expected = ['chunk-A', 'chunk-B']

  // Hit at rank 1 with K=3 -> true
  assert.equal(calculateHitAtK(['chunk-A', 'chunk-C', 'chunk-D'], expected, 3), true)

  // Hit at rank 2 with K=3 -> true
  assert.equal(calculateHitAtK(['chunk-C', 'chunk-B', 'chunk-D'], expected, 3), true)

  // Hit at rank 3 with K=3 -> true
  assert.equal(calculateHitAtK(['chunk-C', 'chunk-D', 'chunk-A'], expected, 3), true)

  // Hit at rank 4 with K=3 -> false (outside top-K)
  assert.equal(
    calculateHitAtK(['chunk-C', 'chunk-D', 'chunk-E', 'chunk-A'], expected, 3),
    false
  )

  // No expected chunks retrieved -> false
  assert.equal(calculateHitAtK(['chunk-C', 'chunk-D'], expected, 3), false)

  // Empty retrieved results -> false
  assert.equal(calculateHitAtK([], expected, 3), false)

  // Invalid K <= 0 -> false
  assert.equal(calculateHitAtK(['chunk-A'], expected, 0), false)
  assert.equal(calculateHitAtK(['chunk-A'], expected, -1), false)

  // Unanswerable query (expected is empty): true if 0 chunks retrieved, false if chunks retrieved
  assert.equal(calculateHitAtK([], [], 3), true)
  assert.equal(calculateHitAtK(['chunk-C'], [], 3), false)
})

test('findFirstRelevantRank returns 1-based index of first matching chunk', () => {
  const expected = ['chunk-A', 'chunk-B']

  assert.equal(findFirstRelevantRank(['chunk-A', 'chunk-C'], expected), 1)
  assert.equal(findFirstRelevantRank(['chunk-C', 'chunk-B'], expected), 2)
  assert.equal(findFirstRelevantRank(['chunk-C', 'chunk-D', 'chunk-A'], expected), 3)
  assert.equal(findFirstRelevantRank(['chunk-C', 'chunk-D'], expected), null)
  assert.equal(findFirstRelevantRank([], expected), null)
  assert.equal(findFirstRelevantRank(['chunk-A'], []), null)
})

test('calculateReciprocalRank computes exact inverse ranks (1.0, 0.5, 0.333...) and 0 for misses', () => {
  const expected = ['chunk-A']

  // Rank 1 -> 1 / 1 = 1.0
  assert.equal(calculateReciprocalRank(['chunk-A'], expected), 1.0)

  // Rank 2 -> 1 / 2 = 0.5
  assert.equal(calculateReciprocalRank(['chunk-B', 'chunk-A'], expected), 0.5)

  // Rank 3 -> 1 / 3 =~ 0.3333333333333333
  const rrRank3 = calculateReciprocalRank(['chunk-B', 'chunk-C', 'chunk-A'], expected)
  assert.ok(Math.abs(rrRank3 - 1 / 3) < 1e-9)

  // Rank 4 -> 1 / 4 = 0.25
  assert.equal(
    calculateReciprocalRank(['chunk-B', 'chunk-C', 'chunk-D', 'chunk-A'], expected),
    0.25
  )

  // Missing relevant chunk -> 0.0
  assert.equal(calculateReciprocalRank(['chunk-B', 'chunk-C'], expected), 0.0)

  // Empty retrieved results -> 0.0
  assert.equal(calculateReciprocalRank([], expected), 0.0)

  // Unanswerable query: 1.0 if empty retrieved, 0.0 if false positive retrieved
  assert.equal(calculateReciprocalRank([], []), 1.0)
  assert.equal(calculateReciprocalRank(['chunk-B'], []), 0.0)
})

test('computeAggregateMetrics produces mathematically exact aggregations across queries', () => {
  const sampleResults: QueryEvalResult[] = [
    // Query 1: Rank 1 (Hit@3 = true, RR = 1.0)
    {
      queryId: 'q1',
      query: 'Query 1',
      category: 'partitioning',
      intent: 'factual',
      isUnanswerable: false,
      expectedChunkIds: ['c1'],
      retrievedChunkIds: ['c1', 'c2'],
      retrievedScores: [0.9, 0.8],
      firstRelevantRank: 1,
      hitAtK: true,
      reciprocalRank: 1.0,
      executionTimeMs: 10,
    },
    // Query 2: Rank 2 (Hit@3 = true, RR = 0.5)
    {
      queryId: 'q2',
      query: 'Query 2',
      category: 'partitioning',
      intent: 'design_tradeoff',
      isUnanswerable: false,
      expectedChunkIds: ['c2'],
      retrievedChunkIds: ['c3', 'c2'],
      retrievedScores: [0.85, 0.8],
      firstRelevantRank: 2,
      hitAtK: true,
      reciprocalRank: 0.5,
      executionTimeMs: 20,
    },
    // Query 3: Miss (Hit@3 = false, RR = 0.0)
    {
      queryId: 'q3',
      query: 'Query 3',
      category: 'consensus',
      intent: 'factual',
      isUnanswerable: false,
      expectedChunkIds: ['c4'],
      retrievedChunkIds: ['c5', 'c6'],
      retrievedScores: [0.7, 0.6],
      firstRelevantRank: null,
      hitAtK: false,
      reciprocalRank: 0.0,
      executionTimeMs: 30,
    },
    // Query 4: Unanswerable true negative (0 chunks retrieved)
    {
      queryId: 'q4',
      query: 'Query 4',
      category: 'unanswerable',
      intent: 'unanswerable',
      isUnanswerable: true,
      expectedChunkIds: [],
      retrievedChunkIds: [],
      retrievedScores: [],
      firstRelevantRank: null,
      hitAtK: true,
      reciprocalRank: 1.0,
      executionTimeMs: 5,
    },
    // Query 5: Unanswerable false positive (1 chunk retrieved)
    {
      queryId: 'q5',
      query: 'Query 5',
      category: 'unanswerable',
      intent: 'unanswerable',
      isUnanswerable: true,
      expectedChunkIds: [],
      retrievedChunkIds: ['c1'],
      retrievedScores: [0.6],
      firstRelevantRank: null,
      hitAtK: false,
      reciprocalRank: 0.0,
      executionTimeMs: 15,
    },
  ]

  const metrics = computeAggregateMetrics(sampleResults, 3)

  assert.equal(metrics.totalQueries, 5)
  assert.equal(metrics.answerableQueries, 3)
  assert.equal(metrics.unanswerableQueries, 2)

  // Hit Rate@3 = 2 hits out of 3 answerable = 2/3 = 0.6667
  assert.equal(metrics.hitRateAtK, 0.6667)

  // MRR = (1.0 + 0.5 + 0.0) / 3 = 1.5 / 3 = 0.5000
  assert.equal(metrics.mrr, 0.5)

  // Unanswerable accuracy: 1 true negative out of 2 unanswerables = 50%
  assert.equal(metrics.unanswerableTrueNegatives, 1)
  assert.equal(metrics.unanswerableAccuracy, 0.5)

  // Category breakdown
  assert.equal(metrics.categoryBreakdown['partitioning']?.hitRateAtK, 1.0)
  assert.equal(metrics.categoryBreakdown['partitioning']?.mrr, 0.75) // (1.0 + 0.5) / 2
  assert.equal(metrics.categoryBreakdown['consensus']?.hitRateAtK, 0.0)
  assert.equal(metrics.categoryBreakdown['consensus']?.mrr, 0.0)

  // Latency quantiles
  assert.equal(metrics.latency.minMs, 5)
  assert.equal(metrics.latency.maxMs, 30)
  assert.equal(metrics.latency.meanMs, 16) // (10+20+30+5+15)/5 = 80/5 = 16
})

// ============================================================================
// 2. DATASET INTEGRITY & CORPUS GROUNDING TESTS
// ============================================================================

test('evaluation dataset strictly conforms to evalDatasetSchema', () => {
  const parsed = evalDatasetSchema.parse(ARCA_EVALUATION_DATASET)
  assert.equal(parsed.name, 'arca-rag-evaluation-dataset-v1')
  assert.equal(parsed.queries.length, 40)
})

test('evaluation dataset covers all 16 verified corpus chunks with no hallucinations', () => {
  const verifiedChunkSet = new Set(VERIFIED_CORPUS_CHUNK_IDS)
  assert.equal(verifiedChunkSet.size, 16)

  const chunksCoveredByDataset = new Set<string>()

  for (const query of ARCA_EVALUATION_QUERIES) {
    if (query.isUnanswerable) {
      assert.equal(
        query.expectedChunkIds.length,
        0,
        `Unanswerable query ${query.id} must have empty expectedChunkIds`
      )
      assert.ok(
        query.ambiguityNotes && query.ambiguityNotes.length > 5,
        `Unanswerable query ${query.id} must document ambiguityNotes`
      )
    } else {
      assert.ok(
        query.expectedChunkIds.length > 0,
        `Answerable query ${query.id} must have at least one expected chunk ID`
      )

      for (const chunkId of query.expectedChunkIds) {
        assert.ok(
          verifiedChunkSet.has(chunkId),
          `Query ${query.id} references chunk ${chunkId} which is NOT in verified corpus!`
        )
        chunksCoveredByDataset.add(chunkId)
      }
    }
  }

  // Confirm that ALL 16 verified chunks are covered across the evaluation queries
  for (const chunkId of VERIFIED_CORPUS_CHUNK_IDS) {
    assert.ok(
      chunksCoveredByDataset.has(chunkId),
      `Verified corpus chunk ${chunkId} is not covered by any evaluation query!`
    )
  }

  assert.equal(chunksCoveredByDataset.size, 16)
})

test('dataset composition matches subphase requirements (30-50 queries, factual + tradeoff + unanswerable)', () => {
  const total = ARCA_EVALUATION_QUERIES.length
  assert.ok(total >= 30 && total <= 50, `Expected 30-50 queries, got ${total}`)

  const answerable = ARCA_EVALUATION_QUERIES.filter((q) => !q.isUnanswerable)
  const unanswerable = ARCA_EVALUATION_QUERIES.filter((q) => q.isUnanswerable)
  const factual = ARCA_EVALUATION_QUERIES.filter((q) => q.intent === 'factual')
  const tradeoff = ARCA_EVALUATION_QUERIES.filter((q) => q.intent === 'design_tradeoff')

  assert.equal(answerable.length, 35)
  assert.equal(unanswerable.length, 5)
  assert.equal(factual.length, 22)
  assert.equal(tradeoff.length, 13)
})

// ============================================================================
// 3. SCHEMA VALIDATION EDGE CASES & MALFORMED ENTRY TESTS
// ============================================================================

test('evalQuerySchema rejects malformed dataset entries', () => {
  // 1. Invalid chunk ID format
  assert.throws(() => {
    evalQuerySchema.parse({
      id: 'test-bad',
      query: 'Valid query text here',
      category: 'partitioning',
      intent: 'factual',
      targetDomain: 'test',
      expectedChunkIds: ['invalid_chunk_format_123'],
      isUnanswerable: false,
      rationale: 'Valid rationale here',
    })
  })

  // 2. Unanswerable query with non-empty expectedChunkIds
  assert.throws(() => {
    evalQuerySchema.parse({
      id: 'test-bad-unanswerable',
      query: 'Valid query text here',
      category: 'unanswerable',
      intent: 'unanswerable',
      targetDomain: 'test',
      expectedChunkIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
      isUnanswerable: true,
      rationale: 'Valid rationale here',
    })
  })

  // 3. Answerable query with empty expectedChunkIds
  assert.throws(() => {
    evalQuerySchema.parse({
      id: 'test-bad-answerable',
      query: 'Valid query text here',
      category: 'partitioning',
      intent: 'factual',
      targetDomain: 'test',
      expectedChunkIds: [],
      isUnanswerable: false,
      rationale: 'Valid rationale here',
    })
  })

  // 4. Query text too short (< 5 chars)
  assert.throws(() => {
    evalQuerySchema.parse({
      id: 'test-short',
      query: 'Why?',
      category: 'partitioning',
      intent: 'factual',
      targetDomain: 'test',
      expectedChunkIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
      isUnanswerable: false,
      rationale: 'Valid rationale here',
    })
  })
})

// ============================================================================
// 4. DETERMINISTIC CORPUS FIXTURE & REPEATABILITY TESTS
// ============================================================================

test('getVerifiedCorpusChunks yields exactly 16 chunks across 4 approved seed documents', () => {
  const chunks = getVerifiedCorpusChunks()
  assert.equal(chunks.length, 16)

  const documentIds = new Set(chunks.map((c) => c.documentId))
  assert.deepEqual(Array.from(documentIds).sort(), [
    'doc-amazon-dynamo-2007',
    'doc-apache-kafka-design-docs',
    'doc-ddia-kleppmann-2017',
    'doc-raft-consensus-2014',
  ])
})

test('createDeterministicCorpusRetriever creates operational, finite 768-dim embeddings', async () => {
  const { retriever, embeddingProvider } = createDeterministicCorpusRetriever()

  const vectors = await embeddingProvider.generateEmbeddings(['Consistent hashing and virtual nodes'])
  assert.equal(vectors.length, 1)
  assert.equal(vectors[0]?.length, 768)

  for (const val of vectors[0] ?? []) {
    assert.ok(Number.isFinite(val), `Expected finite value, got ${val}`)
  }

  // Retrieve single query
  const res = await retriever.retrieve({
    query: 'How does consistent hashing distribute keys across physical storage nodes?',
    topK: 3,
    minScore: 0.2,
  })
  assert.ok(res.chunks.length > 0)
  assert.equal(res.chunks[0]?.chunkId, 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466')
})

test('runEvaluation executes end-to-end and satisfies repeatability guarantees', async () => {
  const report1 = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.24,
  })

  // Verify report schema
  const validatedReport = evaluationReportSchema.parse(report1)
  assert.equal(validatedReport.metrics.totalQueries, 40)
  assert.equal(validatedReport.metrics.answerableQueries, 35)
  assert.equal(validatedReport.metrics.unanswerableQueries, 5)

  // Verify baseline metrics are calculated and non-trivial
  assert.ok(
    validatedReport.metrics.hitRateAtK > 0.8,
    `Hit Rate@3 (${validatedReport.metrics.hitRateAtK}) expected to exceed 0.8`
  )
  assert.ok(
    validatedReport.metrics.mrr > 0.7,
    `MRR (${validatedReport.metrics.mrr}) expected to exceed 0.7`
  )
  assert.ok(
    validatedReport.metrics.unanswerableAccuracy >= 0.8,
    `Unanswerable accuracy (${validatedReport.metrics.unanswerableAccuracy}) expected to be high`
  )

  // Run a second time to assert 100% deterministic repeatability
  const report2 = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.24,
  })

  assert.equal(report1.metrics.hitRateAtK, report2.metrics.hitRateAtK)
  assert.equal(report1.metrics.mrr, report2.metrics.mrr)
  assert.equal(report1.metrics.unanswerableAccuracy, report2.metrics.unanswerableAccuracy)

  for (let i = 0; i < report1.queryResults.length; i++) {
    const q1 = report1.queryResults[i]
    const q2 = report2.queryResults[i]
    assert.equal(q1?.queryId, q2?.queryId)
    assert.deepEqual(q1?.retrievedChunkIds, q2?.retrievedChunkIds)
    assert.equal(q1?.hitAtK, q2?.hitAtK)
    assert.equal(q1?.reciprocalRank, q2?.reciprocalRank)
  }
})

test('runEvaluation reproduces empirical threshold sensitivity at 0.15, 0.24, and 0.50', async () => {
  // Permissive threshold: 0.15 allows false positives on unanswerable queries
  const reportPermissive = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.15,
  })
  assert.equal(reportPermissive.metrics.hitRateAtK, 1.0)
  assert.equal(reportPermissive.metrics.unanswerableAccuracy, 0.4) // 2 of 5 true negatives
  assert.equal(reportPermissive.failures.length, 3)

  // Calibrated offline threshold: 0.24 achieves clean separation on lexical fixture
  const reportCalibrated = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.24,
  })
  assert.equal(reportCalibrated.metrics.hitRateAtK, 1.0)
  assert.equal(reportCalibrated.metrics.unanswerableAccuracy, 1.0)
  assert.equal(reportCalibrated.failures.length, 0)

  // Default production threshold: 0.50 prunes all TF-IDF matches because lexical cosine norms are lower
  const reportProductionDefault = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.50,
  })
  assert.equal(reportProductionDefault.metrics.hitRateAtK, 0.0) // 0 of 35 hits
  assert.equal(reportProductionDefault.metrics.mrr, 0.0)
  assert.equal(reportProductionDefault.metrics.unanswerableAccuracy, 1.0)
  assert.equal(reportProductionDefault.failures.length, 35)
})

