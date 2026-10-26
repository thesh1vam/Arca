/**
 * Arca Retrieval Strategy Comparison Harness (Phase 10.3)
 *
 * Coordinates reproducible, controlled comparison among three retrieval conditions:
 * 1. Condition A: Dense Semantic Baseline (Cloudflare Vectorize bge-base-en-v1.5)
 * 2. Condition B: Sparse Lexical Baseline (BM25 on 16 verified corpus chunks)
 * 3. Condition C: Hybrid Retrieval (Dense Semantic + BM25 via Reciprocal Rank Fusion, k=60)
 *
 * Guarantees:
 * - Uses authoritative 50-query dataset (40 answerable, 10 unanswerable)
 * - Identical ground-truth labels and candidate universe across all conditions
 * - Zero ground-truth leakage or oracle filtering
 * - Strict candidate budget (top-3 evaluated, 16 candidates ranked)
 * - Query-level lineage tracking: records rank movements, regressions, and cross-cutting coverage
 */

import fs from 'node:fs'
import path from 'node:path'
import { ARCA_AUGMENTED_QUERIES } from './augmented-dataset.ts'
import { getVerifiedCorpusChunks } from './corpus.ts'
import { BM25Retriever } from './lexical.ts'
import { fuseReciprocalRank } from './hybrid.ts'
import type { CandidateRank, HybridCandidateMatch } from './hybrid.ts'

export interface QueryStrategyEvaluation {
  readonly queryId: string
  readonly query: string
  readonly category: string
  readonly isUnanswerable: boolean
  readonly expectedChunkIds: readonly string[]
  readonly semanticRank: number | null
  readonly semanticScore: number | null
  readonly lexicalRank: number | null
  readonly lexicalScore: number | null
  readonly hybridRank: number | null
  readonly hybridScore: number | null
  readonly semanticHitAt3: boolean
  readonly lexicalHitAt3: boolean
  readonly hybridHitAt3: boolean
  readonly semanticRr: number
  readonly lexicalRr: number
  readonly hybridRr: number
  readonly hybridMovement: 'improved' | 'regressed' | 'unchanged'
  readonly topHybridCandidates: readonly HybridCandidateMatch[]
}

export interface StrategyMetricsSummary {
  readonly name: string
  readonly totalQueries: number
  readonly answerableQueries: number
  readonly unanswerableQueries: number
  readonly hitRateAt3: number
  readonly mrr: number
  readonly answerableHits: number
  readonly falseNegatives: number
  readonly falsePositives: number
  readonly paraphraseHitRateAt3: number
  readonly paraphraseMrr: number
  readonly crossCuttingEval05Rank: number | null
  readonly crossCuttingEval35Rank: number | null
}

export interface RetrievalStrategyComparisonReport {
  readonly metadata: {
    readonly timestamp: string
    readonly datasetName: string
    readonly totalQueries: number
    readonly answerableCount: number
    readonly unanswerableCount: number
    readonly corpusChunksCount: number
    readonly rrfK: number
    readonly bm25Parameters: { readonly k1: number; readonly b: number }
  }
  readonly summaries: {
    readonly semanticBaseline: StrategyMetricsSummary
    readonly lexicalBaseline: StrategyMetricsSummary
    readonly hybridRrf: StrategyMetricsSummary
  }
  readonly regressions: readonly {
    readonly queryId: string
    readonly query: string
    readonly category: string
    readonly semanticRank: number | null
    readonly hybridRank: number | null
    readonly reason: string
  }[]
  readonly improvements: readonly {
    readonly queryId: string
    readonly query: string
    readonly category: string
    readonly semanticRank: number | null
    readonly hybridRank: number | null
  }[]
  readonly crossCuttingAnalysis: {
    readonly eval05: {
      readonly query: string
      readonly expectedChunkIds: readonly string[]
      readonly semanticRank: number | null
      readonly lexicalRank: number | null
      readonly hybridRank: number | null
      readonly hybridTop3Ids: readonly string[]
    }
    readonly eval35: {
      readonly query: string
      readonly expectedChunkIds: readonly string[]
      readonly semanticRank: number | null
      readonly lexicalRank: number | null
      readonly hybridRank: number | null
      readonly hybridTop3Ids: readonly string[]
    }
  }
  readonly queryEvaluations: readonly QueryStrategyEvaluation[]
}

export interface RunStrategyComparisonOptions {
  readonly liveArtifactPath?: string
  readonly rrfK?: number
  readonly bm25K1?: number
  readonly bm25B?: number
}

/**
 * Runs the controlled retrieval strategy comparison.
 */
export function runStrategyComparison(
  options?: RunStrategyComparisonOptions
): RetrievalStrategyComparisonReport {
  const artifactPath =
    options?.liveArtifactPath ??
    path.resolve(process.cwd(), 'knowledge/eval-results-v2-live.json')

  if (!fs.existsSync(artifactPath)) {
    throw new Error(
      `Phase 10.3 prerequisite failure: live results artifact not found at ${artifactPath}`
    )
  }

  const liveData = JSON.parse(fs.readFileSync(artifactPath, 'utf8'))
  const rawChunks = getVerifiedCorpusChunks()
  const rrfK = options?.rrfK ?? 60
  const k1 = options?.bm25K1 ?? 1.2
  const b = options?.bm25B ?? 0.75

  const bm25 = new BM25Retriever(rawChunks, k1, b)

  const queryEvaluations: QueryStrategyEvaluation[] = []

  let semAnswerableHits = 0
  let semRrSum = 0
  let semFalsePositives = 0
  let semParaphraseHits = 0
  let semParaphraseRrSum = 0

  let lexAnswerableHits = 0
  let lexRrSum = 0
  let lexFalsePositives = 0
  let lexParaphraseHits = 0
  let lexParaphraseRrSum = 0

  let hybAnswerableHits = 0
  let hybRrSum = 0
  let hybFalsePositives = 0
  let hybParaphraseHits = 0
  let hybParaphraseRrSum = 0

  let semEval05Rank: number | null = null
  let semEval35Rank: number | null = null
  let lexEval05Rank: number | null = null
  let lexEval35Rank: number | null = null
  let hybEval05Rank: number | null = null
  let hybEval35Rank: number | null = null
  let hybEval05Top3: string[] = []
  let hybEval35Top3: string[] = []

  const regressions: {
    queryId: string
    query: string
    category: string
    semanticRank: number | null
    hybridRank: number | null
    reason: string
  }[] = []

  const improvements: {
    queryId: string
    query: string
    category: string
    semanticRank: number | null
    hybridRank: number | null
  }[] = []

  const totalAnswerable = ARCA_AUGMENTED_QUERIES.filter((q) => !q.isUnanswerable).length
  const totalUnanswerable = ARCA_AUGMENTED_QUERIES.filter((q) => q.isUnanswerable).length
  const totalParaphrases = ARCA_AUGMENTED_QUERIES.filter(
    (q) => !q.isUnanswerable && q.id.startsWith('eval-p')
  ).length

  for (const q of ARCA_AUGMENTED_QUERIES) {
    const liveMatch = liveData.queryResults.find(
      (qr: { queryId: string }) => qr.queryId === q.id
    )
    if (!liveMatch) {
      throw new Error(`Missing query in live evaluation artifact: ${q.id}`)
    }

    const semanticCandidates: readonly CandidateRank[] = liveMatch.rawCandidates.map(
      (c: { rank: number; chunkId: string; score: number; documentId?: string; sourceId?: string; sectionTitle?: string }) => ({
        rank: c.rank,
        chunkId: c.chunkId,
        score: c.score,
        documentId: c.documentId,
        sourceId: c.sourceId,
        sectionTitle: c.sectionTitle,
      })
    )

    const lexicalMatches = bm25.retrieve(q.query)
    const lexicalCandidates: readonly CandidateRank[] = lexicalMatches.map((m) => ({
      rank: m.rank,
      chunkId: m.chunkId,
      score: m.score,
      documentId: m.documentId,
      sourceId: m.sourceId,
      sectionTitle: m.sectionTitle,
    }))

    const hybridCandidates = fuseReciprocalRank(
      semanticCandidates,
      lexicalCandidates,
      { k: rrfK }
    )

    // Calculate rank for each method
    const findRank = (candidates: readonly { chunkId: string; rank: number }[]): number | null => {
      for (const c of candidates) {
        if (q.expectedChunkIds.includes(c.chunkId)) {
          return c.rank
        }
      }
      return null
    }

    const semRank = findRank(semanticCandidates)
    const lexRank = findRank(lexicalCandidates)
    const hybRank = findRank(hybridCandidates)

    const semHit = semRank !== null && semRank <= 3
    const lexHit = lexRank !== null && lexRank <= 3
    const hybHit = hybRank !== null && hybRank <= 3

    const semRr = semRank !== null ? 1 / semRank : 0
    const lexRr = lexRank !== null ? 1 / lexRank : 0
    const hybRr = hybRank !== null ? 1 / hybRank : 0

    // Semantic candidate score of first relevant (or top)
    const semScore = semRank !== null
      ? (semanticCandidates.find((c) => c.rank === semRank)?.score ?? null)
      : null

    const lexScore = lexRank !== null
      ? (lexicalCandidates.find((c) => c.rank === lexRank)?.score ?? null)
      : null

    const hybScore = hybRank !== null
      ? (hybridCandidates.find((c) => c.rank === hybRank)?.rrfScore ?? null)
      : null

    // Track cross-cutting queries
    if (q.id === 'eval-05') {
      semEval05Rank = semRank
      lexEval05Rank = lexRank
      hybEval05Rank = hybRank
      hybEval05Top3 = hybridCandidates.slice(0, 3).map((c) => c.chunkId)
    }
    if (q.id === 'eval-35') {
      semEval35Rank = semRank
      lexEval35Rank = lexRank
      hybEval35Rank = hybRank
      hybEval35Top3 = hybridCandidates.slice(0, 3).map((c) => c.chunkId)
    }

    // Accumulate metrics
    if (!q.isUnanswerable) {
      if (semHit) semAnswerableHits++
      semRrSum += semRr

      if (lexHit) lexAnswerableHits++
      lexRrSum += lexRr

      if (hybHit) hybAnswerableHits++
      hybRrSum += hybRr

      if (q.id.startsWith('eval-p')) {
        if (semHit) semParaphraseHits++
        semParaphraseRrSum += semRr

        if (lexHit) lexParaphraseHits++
        lexParaphraseRrSum += lexRr

        if (hybHit) hybParaphraseHits++
        hybParaphraseRrSum += hybRr
      }
    } else {
      // In retrieval, if candidate chunks are returned without rejection, it counts as false positive
      // Semantic default minScore 0.50 check
      const semTopScore = semanticCandidates[0]?.score ?? 0
      if (semTopScore >= 0.50) semFalsePositives++

      // Lexical check (any positive term match)
      const lexTopScore = lexicalCandidates[0]?.score ?? 0
      if (lexTopScore > 0) lexFalsePositives++

      // Hybrid produces candidate list for every query
      if (hybridCandidates.length > 0) hybFalsePositives++
    }

    let movement: 'improved' | 'regressed' | 'unchanged' = 'unchanged'
    if (semRank !== null && hybRank !== null) {
      if (hybRank < semRank) {
        movement = 'improved'
        improvements.push({
          queryId: q.id,
          query: q.query,
          category: q.category,
          semanticRank: semRank,
          hybridRank: hybRank,
        })
      } else if (hybRank > semRank) {
        movement = 'regressed'
        regressions.push({
          queryId: q.id,
          query: q.query,
          category: q.category,
          semanticRank: semRank,
          hybridRank: hybRank,
          reason:
            'BM25 term mismatch or adjacent token noise diluted strong dense semantic signal, demoting relevant chunk rank.',
        })
      }
    }

    queryEvaluations.push({
      queryId: q.id,
      query: q.query,
      category: q.category,
      isUnanswerable: q.isUnanswerable,
      expectedChunkIds: q.expectedChunkIds,
      semanticRank: semRank,
      semanticScore: semScore,
      lexicalRank: lexRank,
      lexicalScore: lexScore,
      hybridRank: hybRank,
      hybridScore: hybScore,
      semanticHitAt3: semHit,
      lexicalHitAt3: lexHit,
      hybridHitAt3: hybHit,
      semanticRr: Number(semRr.toFixed(4)),
      lexicalRr: Number(lexRr.toFixed(4)),
      hybridRr: Number(hybRr.toFixed(4)),
      hybridMovement: movement,
      topHybridCandidates: hybridCandidates.slice(0, 3),
    })
  }

  return {
    metadata: {
      timestamp: new Date().toISOString(),
      datasetName: 'arca-rag-evaluation-dataset-v2-augmented',
      totalQueries: ARCA_AUGMENTED_QUERIES.length,
      answerableCount: totalAnswerable,
      unanswerableCount: totalUnanswerable,
      corpusChunksCount: rawChunks.length,
      rrfK,
      bm25Parameters: { k1, b },
    },
    summaries: {
      semanticBaseline: {
        name: 'Semantic Baseline (Vectorize bge-base-en-v1.5)',
        totalQueries: ARCA_AUGMENTED_QUERIES.length,
        answerableQueries: totalAnswerable,
        unanswerableQueries: totalUnanswerable,
        hitRateAt3: Number((semAnswerableHits / totalAnswerable).toFixed(4)),
        mrr: Number((semRrSum / totalAnswerable).toFixed(4)),
        answerableHits: semAnswerableHits,
        falseNegatives: totalAnswerable - semAnswerableHits,
        falsePositives: semFalsePositives,
        paraphraseHitRateAt3: Number((semParaphraseHits / totalParaphrases).toFixed(4)),
        paraphraseMrr: Number((semParaphraseRrSum / totalParaphrases).toFixed(4)),
        crossCuttingEval05Rank: semEval05Rank,
        crossCuttingEval35Rank: semEval35Rank,
      },
      lexicalBaseline: {
        name: 'Lexical Baseline (BM25)',
        totalQueries: ARCA_AUGMENTED_QUERIES.length,
        answerableQueries: totalAnswerable,
        unanswerableQueries: totalUnanswerable,
        hitRateAt3: Number((lexAnswerableHits / totalAnswerable).toFixed(4)),
        mrr: Number((lexRrSum / totalAnswerable).toFixed(4)),
        answerableHits: lexAnswerableHits,
        falseNegatives: totalAnswerable - lexAnswerableHits,
        falsePositives: lexFalsePositives,
        paraphraseHitRateAt3: Number((lexParaphraseHits / totalParaphrases).toFixed(4)),
        paraphraseMrr: Number((lexParaphraseRrSum / totalParaphrases).toFixed(4)),
        crossCuttingEval05Rank: lexEval05Rank,
        crossCuttingEval35Rank: lexEval35Rank,
      },
      hybridRrf: {
        name: 'Hybrid RRF (Semantic + BM25, k=60)',
        totalQueries: ARCA_AUGMENTED_QUERIES.length,
        answerableQueries: totalAnswerable,
        unanswerableQueries: totalUnanswerable,
        hitRateAt3: Number((hybAnswerableHits / totalAnswerable).toFixed(4)),
        mrr: Number((hybRrSum / totalAnswerable).toFixed(4)),
        answerableHits: hybAnswerableHits,
        falseNegatives: totalAnswerable - hybAnswerableHits,
        falsePositives: hybFalsePositives,
        paraphraseHitRateAt3: Number((hybParaphraseHits / totalParaphrases).toFixed(4)),
        paraphraseMrr: Number((hybParaphraseRrSum / totalParaphrases).toFixed(4)),
        crossCuttingEval05Rank: hybEval05Rank,
        crossCuttingEval35Rank: hybEval35Rank,
      },
    },
    regressions,
    improvements,
    crossCuttingAnalysis: {
      eval05: {
        query: 'Comparing data partitioning strategies: consistent hashing ring vs monotonic partitioned commit logs',
        expectedChunkIds: [
          'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466',
          'chk-apache-kafka-design--log-partitioning-parallelism-5d788d7d',
        ],
        semanticRank: semEval05Rank,
        lexicalRank: lexEval05Rank,
        hybridRank: hybEval05Rank,
        hybridTop3Ids: hybEval05Top3,
      },
      eval35: {
        query: 'Combining Event Sourcing with an append-only distributed commit log for event-driven architectures',
        expectedChunkIds: [
          'chk-ddia-kleppmann-2017-cqrs-event-sourcing-patterns-747d2476',
          'chk-apache-kafka-design--distributed-commit-log-event-s-d4c6092c',
        ],
        semanticRank: semEval35Rank,
        lexicalRank: lexEval35Rank,
        hybridRank: hybEval35Rank,
        hybridTop3Ids: hybEval35Top3,
      },
    },
    queryEvaluations,
  }
}
