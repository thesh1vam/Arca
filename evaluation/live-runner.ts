/**
 * Arca Live Retrieval Evaluation Runner (Phase 10.2)
 *
 * Measures the actual production retrieval path against live Cloudflare infrastructure:
 * - Workers AI embeddings: @cf/baai/bge-base-en-v1.5 (768 dimensions)
 * - Cloudflare Vectorize: arca-knowledge-base (cosine metric)
 * - Cloudflare D1: arca-knowledge-db (SQLite relational chunk hydration)
 *
 * Guarantees:
 * - Reuses existing production providers and context construction without altering production behavior.
 * - Captures raw candidate IDs and scores from Vectorize before context filtering, deduplication,
 *   source diversity, and token budgeting.
 * - Measures component timings directly at provider boundaries and reports total end-to-end latency directly.
 * - Clearly documents small-corpus pilot status and separates retrieval from LLM generation.
 */

import {
  createInfrastructureProviders,
  resolveCloudflareEnv,
} from '../generation/env.ts'
import type { InfrastructureProviders } from '../generation/env.ts'
import { constructRetrievalContext } from '../retrieval/context.ts'
import { calculateHitAtK, calculateReciprocalRank, findFirstRelevantRank } from './metrics.ts'
import type {
  CategoryMetricSummary,
  EvalDataset,
  EvalQueryCategory,
  EvalQueryIntent,
} from './types.ts'

export interface RawCandidateMatch {
  readonly rank: number
  readonly chunkId: string
  readonly score: number
  readonly documentId?: string
  readonly sourceId?: string
  readonly sectionTitle?: string
}

export interface LiveQueryTiming {
  readonly embeddingMs: number
  readonly vectorizeMs: number
  readonly hydrationMs: number
  readonly contextMs: number
  readonly totalRetrievalMs: number
}

export interface LiveQueryEvaluationResult {
  readonly queryId: string
  readonly query: string
  readonly category: EvalQueryCategory
  readonly intent: EvalQueryIntent
  readonly isUnanswerable: boolean
  readonly expectedChunkIds: readonly string[]
  readonly rawCandidates: readonly RawCandidateMatch[]
  readonly firstRelevantRank: number | null
  readonly hitAt3: boolean
  readonly reciprocalRank: number
  /** Score of top retrieved candidate (or null if 0 candidates) */
  readonly topRawScore: number | null
  /** Score of first relevant candidate (or null if no relevant candidate retrieved) */
  readonly firstRelevantScore: number | null
  /** Production context selection results at production default minScore: 0.50 */
  readonly productionSelection: {
    readonly selectedChunkIds: readonly string[]
    readonly selectedScores: readonly number[]
    readonly citationsCount: number
    readonly totalTokens: number
  }
  readonly timings: LiveQueryTiming
}

export interface ThresholdSweepPoint {
  readonly threshold: number
  readonly answerableCount: number
  readonly unanswerableCount: number
  readonly hitRateAt3: number
  readonly mrr: number
  readonly unanswerableTrueNegatives: number
  readonly unanswerableAccuracy: number
  readonly falsePositivesCount: number
  readonly falseNegativesCount: number
}

export interface ScoreDistributionStats {
  readonly count: number
  readonly min: number
  readonly max: number
  readonly mean: number
  readonly p50: number
  readonly p95: number
}

export interface LiveEvaluationReport {
  readonly metadata: {
    readonly timestamp: string
    readonly datasetName: string
    readonly datasetVersion: string
    readonly environment: 'cloudflare-live' | 'mock-simulation'
    readonly embeddingModel: string
    readonly vectorizeIndex: string
    readonly pilotNotice: string
    readonly productionDefaultMinScore: number
  }
  readonly corpusSummary: {
    readonly documentsCount: number
    readonly chunksCount: number
  }
  readonly metrics: {
    readonly totalQueries: number
    readonly answerableQueries: number
    readonly unanswerableQueries: number
    readonly hitRateAt3: number
    readonly mrr: number
    readonly unanswerableAccuracy: number
    readonly categoryBreakdown: Record<string, CategoryMetricSummary>
    readonly intentBreakdown: Record<string, CategoryMetricSummary>
  }
  readonly latency: {
    readonly totalRetrieval: {
      readonly meanMs: number
      readonly minMs: number
      readonly maxMs: number
      readonly p50Ms: number
      readonly p95Ms: number
    }
    readonly componentBreakdown: {
      readonly embeddingMeanMs: number
      readonly vectorizeMeanMs: number
      readonly hydrationMeanMs: number
      readonly contextMeanMs: number
    }
  }
  readonly scoreDistributions: {
    readonly answerableTopScores: ScoreDistributionStats
    readonly unanswerableTopScores: ScoreDistributionStats
    /** Separation gap: min(answerableTopScore) - max(unanswerableTopScore) */
    readonly separationGap: number
    readonly separationStatus: 'positive_margin' | 'negative_overlap'
  }
  readonly thresholdSweep: readonly ThresholdSweepPoint[]
  readonly failures: readonly {
    readonly queryId: string
    readonly query: string
    readonly expectedChunkIds: readonly string[]
    readonly issue: string
  }[]
  readonly queryResults: readonly LiveQueryEvaluationResult[]
}

export interface RunLiveEvaluationOptions {
  readonly providers?: InfrastructureProviders
  readonly dataset: EvalDataset
  readonly topK?: number
  readonly productionMinScore?: number
}

function calculatePercentile(values: readonly number[], percentile: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.ceil((percentile / 100) * sorted.length) - 1
  return sorted[Math.max(0, Math.min(index, sorted.length - 1))] ?? 0
}

function calculateStats(values: readonly number[]): ScoreDistributionStats {
  if (values.length === 0) {
    return { count: 0, min: 0, max: 0, mean: 0, p50: 0, p95: 0 }
  }
  const sum = values.reduce((acc, val) => acc + val, 0)
  const sorted = [...values].sort((a, b) => a - b)
  return {
    count: values.length,
    min: sorted[0] ?? 0,
    max: sorted[sorted.length - 1] ?? 0,
    mean: Number((sum / values.length).toFixed(4)),
    p50: Number(calculatePercentile(sorted, 50).toFixed(4)),
    p95: Number(calculatePercentile(sorted, 95).toFixed(4)),
  }
}

/**
 * Runs the live retrieval evaluation against production providers.
 */
export async function runLiveRetrievalEvaluation(
  options: RunLiveEvaluationOptions
): Promise<LiveEvaluationReport> {
  let providers: InfrastructureProviders
  if (options.providers) {
    providers = options.providers
  } else {
    const env = await resolveCloudflareEnv()
    providers = createInfrastructureProviders(env)
  }

  const dataset = options.dataset
  const topK = options.topK ?? 16 // Full corpus candidate query to capture complete candidate ranks
  const productionMinScore = options.productionMinScore ?? 0.50

  const queryResults: LiveQueryEvaluationResult[] = []
  const failures: {
    queryId: string
    query: string
    expectedChunkIds: readonly string[]
    issue: string
  }[] = []

  for (const q of dataset.queries) {
    // 1. Measure Embedding Time
    const t0 = performance.now()
    const vectors = await providers.embeddingProvider.generateEmbeddings([q.query])
    const t1 = performance.now()

    const queryVector = vectors[0]
    if (!queryVector) {
      throw new Error(`Embedding generation returned no vector for query: ${q.id}`)
    }

    // 2. Measure Vectorize Top-K Nearest-Neighbor Search Time
    const matches = await providers.vectorSearchProvider.search(queryVector, { topK })
    const t2 = performance.now()

    // 3. Measure D1 Chunk Hydration Time
    const hydratedChunks = await providers.hydrationProvider.hydrateChunks(matches)
    const t3 = performance.now()

    // 4. Measure In-Memory Context Construction at Production Default (minScore: 0.50)
    const context = constructRetrievalContext(hydratedChunks, {
      query: q.query,
      topK: 5,
      minScore: productionMinScore,
    })
    const t4 = performance.now()

    // Total latency measured directly, avoiding percentile addition fallacy
    const totalRetrievalMs = t4 - t0
    const timings: LiveQueryTiming = {
      embeddingMs: Number((t1 - t0).toFixed(2)),
      vectorizeMs: Number((t2 - t1).toFixed(2)),
      hydrationMs: Number((t3 - t2).toFixed(2)),
      contextMs: Number((t4 - t3).toFixed(2)),
      totalRetrievalMs: Number(totalRetrievalMs.toFixed(2)),
    }

    // Map raw candidates before context filtering
    const rawCandidates: RawCandidateMatch[] = matches.map((m, idx) => ({
      rank: idx + 1,
      chunkId: m.id,
      score: m.score,
      documentId: typeof m.metadata?.documentId === 'string' ? m.metadata.documentId : undefined,
      sourceId: typeof m.metadata?.sourceId === 'string' ? m.metadata.sourceId : undefined,
      sectionTitle: typeof m.metadata?.sectionTitle === 'string' ? m.metadata.sectionTitle : undefined,
    }))

    const rawChunkIds = rawCandidates.map((c) => c.chunkId)
    const firstRelevantRank = findFirstRelevantRank(rawChunkIds, q.expectedChunkIds)
    const hitAt3 = calculateHitAtK(rawChunkIds, q.expectedChunkIds, 3)
    const reciprocalRank = calculateReciprocalRank(rawChunkIds, q.expectedChunkIds)

    const topRawScore = rawCandidates[0]?.score ?? null
    const firstRelevantScore =
      firstRelevantRank !== null ? (rawCandidates[firstRelevantRank - 1]?.score ?? null) : null

    const result: LiveQueryEvaluationResult = {
      queryId: q.id,
      query: q.query,
      category: q.category,
      intent: q.intent,
      isUnanswerable: q.isUnanswerable,
      expectedChunkIds: q.expectedChunkIds,
      rawCandidates,
      firstRelevantRank,
      hitAt3,
      reciprocalRank,
      topRawScore,
      firstRelevantScore,
      productionSelection: {
        selectedChunkIds: context.selectedChunks.map((c) => c.chunkId),
        selectedScores: context.selectedChunks.map((c) => c.score),
        citationsCount: context.citations.length,
        totalTokens: context.totalTokens,
      },
      timings,
    }

    queryResults.push(result)

    // Audit failures under production settings
    if (!q.isUnanswerable && !hitAt3) {
      failures.push({
        queryId: q.id,
        query: q.query,
        expectedChunkIds: q.expectedChunkIds,
        issue:
          firstRelevantRank === null
            ? 'No relevant chunk found in candidate list'
            : `First relevant chunk found at rank ${firstRelevantRank} (> 3)`,
      })
    }
  }

  // Aggregate Metrics Computation
  const answerableResults = queryResults.filter((q) => !q.isUnanswerable)
  const unanswerableResults = queryResults.filter((q) => q.isUnanswerable)

  const hitCount = answerableResults.filter((q) => q.hitAt3).length
  const hitRateAt3 = answerableResults.length > 0 ? hitCount / answerableResults.length : 0

  const mrrSum = answerableResults.reduce((acc, q) => acc + q.reciprocalRank, 0)
  const mrr = answerableResults.length > 0 ? mrrSum / answerableResults.length : 0

  // At production minScore (0.50): unanswerable query is True Negative if 0 chunks survive context threshold
  const unanswerableTrueNegatives = unanswerableResults.filter(
    (q) => q.productionSelection.selectedChunkIds.length === 0
  ).length
  const unanswerableAccuracy =
    unanswerableResults.length > 0
      ? unanswerableTrueNegatives / unanswerableResults.length
      : 1

  // Category and Intent Breakdown
  const categories = Array.from(new Set(queryResults.map((q) => q.category)))
  const categoryBreakdown: Record<string, CategoryMetricSummary> = {}
  for (const cat of categories) {
    const subset = queryResults.filter((q) => q.category === cat && !q.isUnanswerable)
    const catHits = subset.filter((q) => q.hitAt3).length
    const catMrr = subset.reduce((acc, q) => acc + q.reciprocalRank, 0)
    categoryBreakdown[cat] = {
      total: queryResults.filter((q) => q.category === cat).length,
      answerable: subset.length,
      hitRateAtK: subset.length > 0 ? catHits / subset.length : 0,
      mrr: subset.length > 0 ? catMrr / subset.length : 0,
    }
  }

  const intents = Array.from(new Set(queryResults.map((q) => q.intent)))
  const intentBreakdown: Record<string, CategoryMetricSummary> = {}
  for (const intent of intents) {
    const subset = queryResults.filter((q) => q.intent === intent && !q.isUnanswerable)
    const intHits = subset.filter((q) => q.hitAt3).length
    const intMrr = subset.reduce((acc, q) => acc + q.reciprocalRank, 0)
    intentBreakdown[intent] = {
      total: queryResults.filter((q) => q.intent === intent).length,
      answerable: subset.length,
      hitRateAtK: subset.length > 0 ? intHits / subset.length : 0,
      mrr: subset.length > 0 ? intMrr / subset.length : 0,
    }
  }

  // Score Distribution Analysis
  const answerableTopScores = answerableResults
    .map((q) => q.topRawScore)
    .filter((s): s is number => s !== null)
  const unanswerableTopScores = unanswerableResults
    .map((q) => q.topRawScore)
    .filter((s): s is number => s !== null)

  const ansStats = calculateStats(answerableTopScores)
  const unansStats = calculateStats(unanswerableTopScores)
  const separationGap = Number((ansStats.min - unansStats.max).toFixed(4))
  const separationStatus = separationGap > 0 ? 'positive_margin' : 'negative_overlap'

  // Latency Statistics
  const totalLatencies = queryResults.map((q) => q.timings.totalRetrievalMs)
  const embeddingLatencies = queryResults.map((q) => q.timings.embeddingMs)
  const vectorizeLatencies = queryResults.map((q) => q.timings.vectorizeMs)
  const hydrationLatencies = queryResults.map((q) => q.timings.hydrationMs)
  const contextLatencies = queryResults.map((q) => q.timings.contextMs)

  const latencyReport = {
    totalRetrieval: {
      meanMs: Number((totalLatencies.reduce((a, b) => a + b, 0) / totalLatencies.length).toFixed(2)),
      minMs: Math.min(...totalLatencies),
      maxMs: Math.max(...totalLatencies),
      p50Ms: Number(calculatePercentile(totalLatencies, 50).toFixed(2)),
      p95Ms: Number(calculatePercentile(totalLatencies, 95).toFixed(2)),
    },
    componentBreakdown: {
      embeddingMeanMs: Number((embeddingLatencies.reduce((a, b) => a + b, 0) / embeddingLatencies.length).toFixed(2)),
      vectorizeMeanMs: Number((vectorizeLatencies.reduce((a, b) => a + b, 0) / vectorizeLatencies.length).toFixed(2)),
      hydrationMeanMs: Number((hydrationLatencies.reduce((a, b) => a + b, 0) / hydrationLatencies.length).toFixed(2)),
      contextMeanMs: Number((contextLatencies.reduce((a, b) => a + b, 0) / contextLatencies.length).toFixed(2)),
    },
  }

  // Threshold Sweep across candidate scores (0.40 to 0.85 in 0.05 increments)
  const thresholdSweep: ThresholdSweepPoint[] = []
  const sweepThresholds = [0.40, 0.45, 0.50, 0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85]

  for (const th of sweepThresholds) {
    let sweepHits = 0
    let sweepMrrSum = 0
    let falseNegatives = 0

    for (const q of answerableResults) {
      // Relevant candidate must be in top 3 AND have score >= threshold
      const relevantMatches = q.rawCandidates.filter(
        (c) => q.expectedChunkIds.includes(c.chunkId) && c.score >= th
      )
      if (relevantMatches.length > 0 && relevantMatches[0] && relevantMatches[0].rank <= 3) {
        sweepHits++
        sweepMrrSum += 1 / relevantMatches[0].rank
      } else {
        falseNegatives++
      }
    }

    let unansTrueNeg = 0
    let falsePositives = 0
    for (const q of unanswerableResults) {
      // Unanswerable query is True Negative if NO candidate scores >= threshold
      const candidatesAbove = q.rawCandidates.filter((c) => c.score >= th)
      if (candidatesAbove.length === 0) {
        unansTrueNeg++
      } else {
        falsePositives++
      }
    }

    thresholdSweep.push({
      threshold: th,
      answerableCount: answerableResults.length,
      unanswerableCount: unanswerableResults.length,
      hitRateAt3: Number((sweepHits / answerableResults.length).toFixed(4)),
      mrr: Number((sweepMrrSum / answerableResults.length).toFixed(4)),
      unanswerableTrueNegatives: unansTrueNeg,
      unanswerableAccuracy: Number((unansTrueNeg / unanswerableResults.length).toFixed(4)),
      falsePositivesCount: falsePositives,
      falseNegativesCount: falseNegatives,
    })
  }

  return {
    metadata: {
      timestamp: new Date().toISOString(),
      datasetName: dataset.name,
      datasetVersion: dataset.version,
      environment: 'cloudflare-live',
      embeddingModel: '@cf/baai/bge-base-en-v1.5',
      vectorizeIndex: 'arca-knowledge-base',
      pilotNotice:
        'Small-corpus pilot evaluation grounded in 16 authoritative chunks across 4 landmark technical documents. Cosine scores reflect dense neural embeddings from Cloudflare Vectorize.',
      productionDefaultMinScore: productionMinScore,
    },
    corpusSummary: {
      documentsCount: dataset.corpusSummary.documentsCount,
      chunksCount: dataset.corpusSummary.chunksCount,
    },
    metrics: {
      totalQueries: queryResults.length,
      answerableQueries: answerableResults.length,
      unanswerableQueries: unanswerableResults.length,
      hitRateAt3: Number(hitRateAt3.toFixed(4)),
      mrr: Number(mrr.toFixed(4)),
      unanswerableAccuracy: Number(unanswerableAccuracy.toFixed(4)),
      categoryBreakdown,
      intentBreakdown,
    },
    latency: latencyReport,
    scoreDistributions: {
      answerableTopScores: ansStats,
      unanswerableTopScores: unansStats,
      separationGap,
      separationStatus,
    },
    thresholdSweep,
    failures,
    queryResults,
  }
}
