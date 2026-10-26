/**
 * Arca Hybrid Retrieval & Strategy Comparison Unit & Integration Tests (Phase 10.3)
 *
 * Verifies:
 * - BM25Retriever indexing, Robertson-Spärck Jones IDF, and term weighting
 * - fuseReciprocalRank mathematical correctness, lineage tracking, and tie-breaking
 * - runStrategyComparison across all 50 queries against the live Vectorize candidate artifact
 * - Query-level regression detection (eval-p02 demotion from Rank 1 to Rank 2)
 * - Multi-source cross-cutting query coverage for eval-05 and eval-35
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { BM25Retriever } from '../evaluation/lexical.ts'
import { fuseReciprocalRank } from '../evaluation/hybrid.ts'
import { runStrategyComparison } from '../evaluation/strategy-comparison.ts'
import { getVerifiedCorpusChunks } from '../evaluation/corpus.ts'
import type { CandidateRank } from '../evaluation/hybrid.ts'

test('BM25Retriever indexes 16 verified corpus chunks and ranks term-relevant passages accurately', () => {
  const chunks = getVerifiedCorpusChunks()
  assert.equal(chunks.length, 16)

  const bm25 = new BM25Retriever(chunks)
  assert.equal(bm25.k1, 1.2)
  assert.equal(bm25.b, 0.75)

  // Test query with exact technical vocabulary
  const results = bm25.retrieve('consistent hashing virtual nodes token ring')
  assert.ok(results.length > 0)
  assert.equal(results[0]?.rank, 1)
  assert.equal(
    results[0]?.chunkId,
    'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'
  )
  assert.ok(results[0].score > 5.0)

  // Empty or non-matching query returns zero or empty matches
  const emptyResults = bm25.retrieve('xyznonexistentterm12345', { minScore: 0.1 })
  assert.equal(emptyResults.length, 0)
})

test('BM25Retriever suffers from lexical mismatch on natural paraphrases without verbatim tokens', () => {
  const bm25 = new BM25Retriever()
  // eval-p02 query phrasing
  const query =
    'What distinct operational states can a cluster participant cycle between during consensus leadership shifts?'
  const results = bm25.retrieve(query)

  // The expected chunk is chk-raft-consensus-2014-state-transitions-server-roles-29e96af6
  const expectedId = 'chk-raft-consensus-2014-state-transitions-server-roles-29e96af6'
  const match = results.find((r) => r.chunkId === expectedId)

  // In BM25, consensus-decomposition ranks #1 due to repeated generic terms, pushing expected chunk to rank 5
  assert.ok(match, 'Expected chunk should be in candidate list')
  assert.ok(match.rank > 3, `Expected chunk rank (${match.rank}) must be > 3 (miss in top 3)`)
})

test('fuseReciprocalRank implements standard RRF formula and preserves full candidate lineage', () => {
  const semantic: CandidateRank[] = [
    { rank: 1, chunkId: 'chk-A', score: 0.88, sourceId: 'src-1' },
    { rank: 2, chunkId: 'chk-B', score: 0.75, sourceId: 'src-2' },
    { rank: 3, chunkId: 'chk-C', score: 0.65, sourceId: 'src-3' },
  ]

  const lexical: CandidateRank[] = [
    { rank: 1, chunkId: 'chk-B', score: 8.5, sourceId: 'src-2' },
    { rank: 2, chunkId: 'chk-A', score: 6.2, sourceId: 'src-1' },
    { rank: 3, chunkId: 'chk-D', score: 4.1, sourceId: 'src-4' },
  ]

  // With k = 60:
  // chk-A: 1/(60+1) + 1/(60+2) = 1/61 + 1/62 = 0.016393 + 0.016129 = 0.032522
  // chk-B: 1/(60+2) + 1/(60+1) = 1/62 + 1/61 = 0.032522 (tie, broken by chunkId: 'chk-A' < 'chk-B')
  // chk-C: 1/(60+3) = 1/63 = 0.015873
  // chk-D: 1/(60+3) = 1/63 = 0.015873
  const fused = fuseReciprocalRank(semantic, lexical, { k: 60 })

  assert.equal(fused.length, 4)
  assert.equal(fused[0]?.chunkId, 'chk-A')
  assert.equal(fused[0]?.rank, 1)
  assert.equal(fused[0]?.semanticRank, 1)
  assert.equal(fused[0]?.lexicalRank, 2)
  assert.equal(fused[0]?.semanticScore, 0.88)
  assert.equal(fused[0]?.lexicalScore, 6.2)

  assert.equal(fused[1]?.chunkId, 'chk-B')
  assert.equal(fused[1]?.rank, 2)
  assert.equal(fused[1]?.semanticRank, 2)
  assert.equal(fused[1]?.lexicalRank, 1)

  // Lineage is preserved for items only present in one list
  const chunkD = fused.find((c) => c.chunkId === 'chk-D')
  assert.ok(chunkD)
  assert.equal(chunkD.semanticRank, null)
  assert.equal(chunkD.lexicalRank, 3)
})

test('runStrategyComparison executes full 50-query comparison and measures accurate strategy tradeoffs', () => {
  const report = runStrategyComparison()

  // Verify dataset summary
  assert.equal(report.metadata.totalQueries, 50)
  assert.equal(report.metadata.answerableCount, 40)
  assert.equal(report.metadata.unanswerableCount, 10)
  assert.equal(report.metadata.corpusChunksCount, 16)

  const { semanticBaseline, lexicalBaseline, hybridRrf } = report.summaries

  // 1. Semantic Baseline Metrics
  assert.equal(semanticBaseline.hitRateAt3, 1.0)
  assert.equal(semanticBaseline.mrr, 0.9625)
  assert.equal(semanticBaseline.paraphraseHitRateAt3, 1.0)
  assert.equal(semanticBaseline.paraphraseMrr, 1.0)

  // 2. Lexical Baseline Metrics (shows regression on paraphrase eval-p02)
  assert.equal(lexicalBaseline.hitRateAt3, 0.975) // 39/40 hits (1 false negative)
  assert.equal(lexicalBaseline.falseNegatives, 1)
  assert.equal(lexicalBaseline.paraphraseHitRateAt3, 0.8) // 4/5 hits

  // 3. Hybrid RRF Metrics
  assert.equal(hybridRrf.hitRateAt3, 1.0)
  assert.equal(hybridRrf.mrr, 0.9875)
  assert.equal(hybridRrf.paraphraseHitRateAt3, 1.0)
  // Paraphrase MRR regresses from 1.0000 to 0.9000 due to eval-p02 demotion
  assert.equal(hybridRrf.paraphraseMrr, 0.9)

  // 4. Verify specific query-level movements
  // Three queries improved to rank 1
  const improvedIds = report.improvements.map((i) => i.queryId)
  assert.ok(improvedIds.includes('eval-05'))
  assert.ok(improvedIds.includes('eval-17'))
  assert.ok(improvedIds.includes('eval-34'))

  // eval-p02 suffered regression from Rank 1 to Rank 2
  const regressed = report.regressions.find((r) => r.queryId === 'eval-p02')
  assert.ok(regressed, 'eval-p02 must be flagged as a regression')
  assert.equal(regressed.semanticRank, 1)
  assert.equal(regressed.hybridRank, 2)

  // 5. Verify cross-cutting queries preserve multi-source evidence
  assert.equal(report.crossCuttingAnalysis.eval05.hybridRank, 1)
  assert.ok(
    report.crossCuttingAnalysis.eval05.hybridTop3Ids.includes(
      'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'
    )
  )
  assert.ok(
    report.crossCuttingAnalysis.eval05.hybridTop3Ids.includes(
      'chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d'
    )
  )

  assert.equal(report.crossCuttingAnalysis.eval35.hybridRank, 1)
  assert.ok(
    report.crossCuttingAnalysis.eval35.hybridTop3Ids.includes(
      'chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c'
    )
  )
  assert.ok(
    report.crossCuttingAnalysis.eval35.hybridTop3Ids.includes(
      'chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476'
    )
  )
})
