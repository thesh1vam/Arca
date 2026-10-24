/**
 * Arca RAG Evaluation Harness (Phase 10.1)
 *
 * Coordinates deterministic evaluation runs across the Arca evaluation dataset:
 * - Executes queries against SemanticRetriever without modifying production code
 * - Computes Hit Rate@3, Mean Reciprocal Rank (MRR), and unanswerable handling
 * - Produces typed, schema-validated EvaluationReport payloads
 * - Supports both offline deterministic fixture and live Cloudflare environments
 */

import type { SemanticRetriever } from '../retrieval/retriever.ts'
import { evaluationReportSchema } from '../validation/evaluation.ts'
import { createDeterministicCorpusRetriever } from './corpus.ts'
import { ARCA_EVALUATION_DATASET } from './dataset.ts'
import {
  calculateHitAtK,
  calculateReciprocalRank,
  computeAggregateMetrics,
  findFirstRelevantRank,
} from './metrics.ts'
import type {
  EvaluationReport,
  EvalDataset,
  QueryEvalResult,
} from './types.ts'

export interface EvaluationHarnessOptions {
  /** The SemanticRetriever instance under test (defaults to deterministic corpus retriever) */
  readonly retriever?: SemanticRetriever
  /** The evaluation dataset to execute against (defaults to ARCA_EVALUATION_DATASET) */
  readonly dataset?: EvalDataset
  /** Cutoff rank for Hit Rate calculation (default: 3) */
  readonly topK?: number
  /** Minimum similarity score threshold passed to retriever (default: 0.15) */
  readonly minScore?: number
  /** Label indicating runtime environment */
  readonly environment?: 'deterministic-fixture' | 'cloudflare-live'
}

/**
 * Executes a full evaluation benchmark run.
 */
export async function runEvaluation(
  options?: EvaluationHarnessOptions
): Promise<EvaluationReport> {
  const dataset = options?.dataset ?? ARCA_EVALUATION_DATASET
  const topK = options?.topK ?? 3
  const minScore = options?.minScore ?? 0.24
  const environment = options?.environment ?? 'deterministic-fixture'

  // If no retriever was provided, spin up the deterministic corpus fixture
  const retriever =
    options?.retriever ?? createDeterministicCorpusRetriever().retriever

  const queryResults: QueryEvalResult[] = []
  const failures: {
    queryId: string
    query: string
    expectedChunkIds: readonly string[]
    retrievedChunkIds: readonly string[]
    issue: string
  }[] = []

  for (const q of dataset.queries) {
    const start = Date.now()
    let retrievedChunkIds: readonly string[] = []
    let retrievedScores: readonly number[] = []

    try {
      const retrievalResult = await retriever.retrieve({
        query: q.query,
        topK,
        minScore,
      })
      retrievedChunkIds = retrievalResult.chunks.map((c) => c.chunkId)
      retrievedScores = retrievalResult.chunks.map((c) => c.score)
    } catch (err) {
      failures.push({
        queryId: q.id,
        query: q.query,
        expectedChunkIds: q.expectedChunkIds,
        retrievedChunkIds: [],
        issue: `Retriever error: ${err instanceof Error ? err.message : String(err)}`,
      })
    }

    const elapsedMs = Math.max(0, Date.now() - start)
    const firstRelevantRank = findFirstRelevantRank(
      retrievedChunkIds,
      q.expectedChunkIds
    )
    const hitAtK = calculateHitAtK(retrievedChunkIds, q.expectedChunkIds, topK)
    const reciprocalRank = calculateReciprocalRank(
      retrievedChunkIds,
      q.expectedChunkIds
    )

    queryResults.push({
      queryId: q.id,
      query: q.query,
      category: q.category,
      intent: q.intent,
      isUnanswerable: q.isUnanswerable,
      expectedChunkIds: q.expectedChunkIds,
      retrievedChunkIds,
      retrievedScores,
      firstRelevantRank,
      hitAtK,
      reciprocalRank,
      executionTimeMs: elapsedMs,
    })

    // Failure auditing
    if (!q.isUnanswerable && !hitAtK) {
      failures.push({
        queryId: q.id,
        query: q.query,
        expectedChunkIds: q.expectedChunkIds,
        retrievedChunkIds,
        issue:
          firstRelevantRank === null
            ? 'No relevant chunk retrieved'
            : `Relevant chunk found at rank ${firstRelevantRank} (> ${topK})`,
      })
    } else if (q.isUnanswerable && retrievedChunkIds.length > 0) {
      failures.push({
        queryId: q.id,
        query: q.query,
        expectedChunkIds: [],
        retrievedChunkIds,
        issue: `False positive retrieval for unanswerable query: retrieved ${retrievedChunkIds.length} chunks`,
      })
    }
  }

  const metrics = computeAggregateMetrics(queryResults, topK)

  const report: EvaluationReport = {
    metadata: {
      timestamp: new Date().toISOString(),
      datasetName: dataset.name,
      datasetVersion: dataset.version,
      environment,
      retrieverConfig: {
        topK,
        minScore,
      },
    },
    corpusSummary: {
      documentsCount: dataset.corpusSummary.documentsCount,
      chunksCount: dataset.corpusSummary.chunksCount,
    },
    metrics,
    failures,
    queryResults,
  }

  // Validate report against Zod schema to guarantee contract integrity
  return evaluationReportSchema.parse(report)
}
