/**
 * Arca RAG Evaluation Foundation Types (Phase 10.1)
 *
 * Establishes typed contracts for offline and live retrieval evaluation:
 * - Evaluation query schemas and categories
 * - Expected relevant chunk mappings and ambiguity notes
 * - Per-query evaluation metrics (Hit@K, Reciprocal Rank)
 * - Aggregate evaluation benchmark reporting (Hit Rate@K, MRR, latency)
 */

export type EvalQueryCategory =
  | 'partitioning'
  | 'replication'
  | 'consensus'
  | 'storage'
  | 'messaging'
  | 'caching_networking'
  | 'architecture_patterns'
  | 'unanswerable'

export type EvalQueryIntent =
  | 'factual'
  | 'design_tradeoff'
  | 'unanswerable'

/**
 * Canonical evaluation query entry.
 */
export interface EvalQuery {
  /** Unique stable query identifier (e.g. 'eval-01') */
  readonly id: string
  /** The natural-language query string */
  readonly query: string
  /** Technical system design domain category */
  readonly category: EvalQueryCategory
  /** Intent of the query */
  readonly intent: EvalQueryIntent
  /** Subsystem or topic domain */
  readonly targetDomain: string
  /**
   * Expected relevant chunk IDs verified against inspected corpus.
   * Multi-label relevance is supported. Empty for unanswerable queries.
   */
  readonly expectedChunkIds: readonly string[]
  /** True if the question cannot be answered by the current 16-chunk corpus */
  readonly isUnanswerable: boolean
  /** Documentation on ambiguity or missing literature coverage */
  readonly ambiguityNotes?: string
  /** Engineering rationale for why the expected chunks are authoritative */
  readonly rationale: string
}

/**
 * Machine-readable evaluation dataset container.
 */
export interface EvalDataset {
  readonly name: string
  readonly version: string
  readonly description: string
  readonly corpusSummary: {
    readonly documentsCount: number
    readonly chunksCount: number
    readonly chunkIds: readonly string[]
  }
  readonly queries: readonly EvalQuery[]
}

/**
 * Result of evaluating a single query against a retriever.
 */
export interface QueryEvalResult {
  readonly queryId: string
  readonly query: string
  readonly category: EvalQueryCategory
  readonly intent: EvalQueryIntent
  readonly isUnanswerable: boolean
  readonly expectedChunkIds: readonly string[]
  readonly retrievedChunkIds: readonly string[]
  readonly retrievedScores: readonly number[]
  /** 1-based rank of the first relevant chunk in retrieved results, or null if not found */
  readonly firstRelevantRank: number | null
  /** True if at least one expected chunk was retrieved in the top K */
  readonly hitAtK: boolean
  /** Reciprocal rank: 1 / firstRelevantRank, or 0 if no expected chunk retrieved */
  readonly reciprocalRank: number
  readonly executionTimeMs: number
}

/**
 * Summary metrics for a category or intent slice.
 */
export interface CategoryMetricSummary {
  readonly total: number
  readonly answerable: number
  readonly hitRateAtK: number
  readonly mrr: number
}

/**
 * Complete aggregate evaluation report metrics.
 */
export interface AggregateMetrics {
  /** Total number of queries in dataset */
  readonly totalQueries: number
  /** Number of answerable queries evaluated */
  readonly answerableQueries: number
  /** Number of unanswerable queries evaluated */
  readonly unanswerableQueries: number
  /** Top-K cutoff used for hit rate (default: 3) */
  readonly k: number
  /**
   * Hit Rate @ K across answerable queries:
   * Proportion of queries where at least one expected chunk was in top K.
   */
  readonly hitRateAtK: number
  /**
   * Mean Reciprocal Rank across answerable queries:
   * Mean of (1 / rank) for the first relevant retrieved chunk.
   */
  readonly mrr: number
  /** Number of unanswerable queries that correctly returned 0 matches above threshold */
  readonly unanswerableTrueNegatives: number
  /** Proportion of unanswerable queries correctly yielding no false positive matches */
  readonly unanswerableAccuracy: number
  /** Metrics segmented by category */
  readonly categoryBreakdown: Record<string, CategoryMetricSummary>
  /** Metrics segmented by intent */
  readonly intentBreakdown: Record<string, CategoryMetricSummary>
  /** Execution latency metrics */
  readonly latency: {
    readonly meanMs: number
    readonly minMs: number
    readonly maxMs: number
    readonly p50Ms: number
    readonly p95Ms: number
  }
}

/**
 * Complete evaluation run report payload.
 */
export interface EvaluationReport {
  readonly metadata: {
    readonly timestamp: string
    readonly datasetName: string
    readonly datasetVersion: string
    readonly environment: 'deterministic-fixture' | 'cloudflare-live'
    readonly retrieverConfig: {
      readonly topK: number
      readonly minScore: number
    }
  }
  readonly corpusSummary: {
    readonly documentsCount: number
    readonly chunksCount: number
  }
  readonly metrics: AggregateMetrics
  readonly failures: readonly {
    readonly queryId: string
    readonly query: string
    readonly expectedChunkIds: readonly string[]
    readonly retrievedChunkIds: readonly string[]
    readonly issue: string
  }[]
  readonly queryResults: readonly QueryEvalResult[]
}
