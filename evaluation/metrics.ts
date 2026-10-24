/**
 * Arca Retrieval Evaluation Metrics Calculation (Phase 10.1)
 *
 * Implements deterministic, pure calculation functions for:
 * - Hit Rate @ K (default K=3)
 * - Mean Reciprocal Rank (MRR)
 * - True Negative rate for unanswerable/out-of-domain queries
 * - Execution latency quantiles (p50, p95, mean)
 *
 * Mathematical Definitions:
 *
 * 1. Hit@K for query q with expected relevant chunks E(q) and retrieved list R(q):
 *    Hit@K(q) = 1 if exists c in R[1..K](q) such that c in E(q); else 0
 *    Hit Rate@K = (1 / |Q_answerable|) * sum_{q in Q_answerable} Hit@K(q)
 *
 * 2. Reciprocal Rank (RR) for query q:
 *    rank(q) = min { i >= 1 | R[i](q) in E(q) }
 *    RR(q) = 1 / rank(q) if rank(q) is defined; else 0
 *    MRR = (1 / |Q_answerable|) * sum_{q in Q_answerable} RR(q)
 *
 * 3. Unanswerable Query Handling:
 *    Unanswerable queries represent intentionally unanswerable or out-of-domain topics.
 *    For such queries (E(q) = empty), a true negative occurs when R(q) is empty.
 *    Unanswerable queries are tracked in unanswerableAccuracy and excluded from the
 *    answerable Hit Rate@K and MRR denominator so relevance is not distorted.
 */

import type {
  AggregateMetrics,
  CategoryMetricSummary,
  QueryEvalResult,
} from './types.ts'

/**
 * Checks whether at least one expected relevant chunk is present within the top K retrieved results.
 */
export function calculateHitAtK(
  retrievedChunkIds: readonly string[],
  expectedChunkIds: readonly string[],
  k: number
): boolean {
  if (k <= 0) return false

  // Unanswerable query case
  if (expectedChunkIds.length === 0) {
    return retrievedChunkIds.length === 0
  }

  const topKRetrieved = retrievedChunkIds.slice(0, k)
  const expectedSet = new Set(expectedChunkIds)

  return topKRetrieved.some((id) => expectedSet.has(id))
}

/**
 * Finds the 1-based rank of the first relevant chunk in the retrieved results.
 * Returns null if no expected chunk is retrieved.
 */
export function findFirstRelevantRank(
  retrievedChunkIds: readonly string[],
  expectedChunkIds: readonly string[]
): number | null {
  if (expectedChunkIds.length === 0 || retrievedChunkIds.length === 0) {
    return null
  }

  const expectedSet = new Set(expectedChunkIds)
  for (let i = 0; i < retrievedChunkIds.length; i++) {
    const chunkId = retrievedChunkIds[i]
    if (chunkId && expectedSet.has(chunkId)) {
      return i + 1 // 1-based rank
    }
  }

  return null
}

/**
 * Calculates the Reciprocal Rank (RR = 1 / rank) of the first relevant retrieved chunk.
 * Returns 0 if no expected relevant chunk is retrieved.
 * For unanswerable queries, returns 1 if 0 chunks retrieved (true negative), else 0.
 */
export function calculateReciprocalRank(
  retrievedChunkIds: readonly string[],
  expectedChunkIds: readonly string[]
): number {
  if (expectedChunkIds.length === 0) {
    return retrievedChunkIds.length === 0 ? 1 : 0
  }

  const rank = findFirstRelevantRank(retrievedChunkIds, expectedChunkIds)
  if (rank === null) {
    return 0
  }

  return 1 / rank
}

/**
 * Computes deterministic percentile from a sorted numerical array.
 */
function computePercentile(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) return 0
  if (sortedValues.length === 1) return sortedValues[0] ?? 0

  const clampedP = Math.max(0, Math.min(percentile, 1))
  const index = clampedP * (sortedValues.length - 1)
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  const weight = index - lower

  const lowerVal = sortedValues[lower] ?? 0
  const upperVal = sortedValues[upper] ?? 0

  return Math.round((lowerVal + weight * (upperVal - lowerVal)) * 100) / 100
}

/**
 * Summarizes Hit Rate@K and MRR for an arbitrary subset of queries.
 */
function summarizeQuerySubset(
  subset: readonly QueryEvalResult[]
): CategoryMetricSummary {
  const answerable = subset.filter((q) => !q.isUnanswerable)
  if (answerable.length === 0) {
    return {
      total: subset.length,
      answerable: 0,
      hitRateAtK: 0,
      mrr: 0,
    }
  }

  const hits = answerable.filter((q) => q.hitAtK).length
  const sumRR = answerable.reduce((acc, q) => acc + q.reciprocalRank, 0)

  return {
    total: subset.length,
    answerable: answerable.length,
    hitRateAtK: Math.round((hits / answerable.length) * 10000) / 10000,
    mrr: Math.round((sumRR / answerable.length) * 10000) / 10000,
  }
}

/**
 * Aggregates per-query evaluation results into complete benchmark metrics.
 */
export function computeAggregateMetrics(
  results: readonly QueryEvalResult[],
  k = 3
): AggregateMetrics {
  const totalQueries = results.length
  const answerable = results.filter((q) => !q.isUnanswerable)
  const unanswerable = results.filter((q) => q.isUnanswerable)

  // Overall Hit Rate@K across answerable queries
  const answerableHits = answerable.filter((q) => q.hitAtK).length
  const hitRateAtK =
    answerable.length > 0
      ? Math.round((answerableHits / answerable.length) * 10000) / 10000
      : 0

  // Overall MRR across answerable queries
  const answerableSumRR = answerable.reduce((acc, q) => acc + q.reciprocalRank, 0)
  const mrr =
    answerable.length > 0
      ? Math.round((answerableSumRR / answerable.length) * 10000) / 10000
      : 0

  // Unanswerable true negative handling
  const unanswerableTrueNegatives = unanswerable.filter(
    (q) => q.retrievedChunkIds.length === 0
  ).length
  const unanswerableAccuracy =
    unanswerable.length > 0
      ? Math.round((unanswerableTrueNegatives / unanswerable.length) * 10000) / 10000
      : 1

  // Segmented category breakdown
  const categoryGroups = new Map<string, QueryEvalResult[]>()
  for (const r of results) {
    const list = categoryGroups.get(r.category) ?? []
    list.push(r)
    categoryGroups.set(r.category, list)
  }
  const categoryBreakdown: Record<string, CategoryMetricSummary> = {}
  for (const [cat, items] of categoryGroups.entries()) {
    categoryBreakdown[cat] = summarizeQuerySubset(items)
  }

  // Segmented intent breakdown
  const intentGroups = new Map<string, QueryEvalResult[]>()
  for (const r of results) {
    const list = intentGroups.get(r.intent) ?? []
    list.push(r)
    intentGroups.set(r.intent, list)
  }
  const intentBreakdown: Record<string, CategoryMetricSummary> = {}
  for (const [intent, items] of intentGroups.entries()) {
    intentBreakdown[intent] = summarizeQuerySubset(items)
  }

  // Latency quantiles
  const latencies = results.map((r) => r.executionTimeMs).sort((a, b) => a - b)
  const totalLatency = latencies.reduce((acc, val) => acc + val, 0)
  const meanLatency =
    latencies.length > 0
      ? Math.round((totalLatency / latencies.length) * 100) / 100
      : 0

  return {
    totalQueries,
    answerableQueries: answerable.length,
    unanswerableQueries: unanswerable.length,
    k,
    hitRateAtK,
    mrr,
    unanswerableTrueNegatives,
    unanswerableAccuracy,
    categoryBreakdown,
    intentBreakdown,
    latency: {
      meanMs: meanLatency,
      minMs: latencies[0] ?? 0,
      maxMs: latencies[latencies.length - 1] ?? 0,
      p50Ms: computePercentile(latencies, 0.5),
      p95Ms: computePercentile(latencies, 0.95),
    },
  }
}
