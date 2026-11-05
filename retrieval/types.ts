/**
 * Arca Semantic Retrieval Types (Phase 5)
 *
 * Defines canonical data contracts for semantic vector search, D1 chunk hydration,
 * context budget construction, and grounded citation mapping.
 */

import type { Citation, CitationSourceType } from '../domain/citation.ts'

/**
 * Parameters guiding semantic retrieval for a user or system query.
 */
export interface RetrievalQuery {
  /** The natural-language query to embed and retrieve grounding context for */
  readonly query: string
  /** Maximum number of nearest-neighbor vector candidates to retrieve (default: 5, max: 20) */
  readonly topK?: number
  /**
   * Configurable initial operational heuristic score threshold (0.0 to 1.0, default: 0.5).
   * Note: This is an operational filtering heuristic to prune distant vectors, not an
   * empirically validated semantic relevance threshold. Adjust based on retrieval recall/precision needs.
   */
  readonly minScore?: number
  /** Optional source identifier to restrict vector retrieval (e.g. 'src-amazon-dynamo-2007') */
  readonly filterSourceId?: string
  /** Optional source document types to include (e.g. ['paper', 'book']) */
  readonly filterSourceTypes?: readonly CitationSourceType[]
  /** Optional topic tags to filter or prioritize (e.g. ['consistent-hashing']) */
  readonly filterTopics?: readonly string[]
  /** Maximum total tokens allocated for the assembled context window (default: 1500) */
  readonly maxContextTokens?: number
  /** Maximum number of chunks permitted from any single source document to maintain diversity (default: 2) */
  readonly maxChunksPerSource?: number
}

/**
 * Raw vector match returned by Cloudflare Vectorize.
 */
export interface VectorSearchMatch {
  readonly id: string
  readonly score: number
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

/**
 * Low-level query options passed to the vector search provider.
 */
export interface VectorSearchOptions {
  readonly topK: number
  readonly filterSourceId?: string
  readonly filterDocumentId?: string
}

/**
 * Vector search provider interface abstraction.
 */
export interface VectorSearchProvider {
  search(
    vector: readonly number[],
    options?: VectorSearchOptions
  ): Promise<readonly VectorSearchMatch[]>
}

/**
 * Intermediate chunk hydrated with relational metadata and text content from Cloudflare D1.
 */
export interface HydratedChunk {
  readonly chunkId: string
  readonly documentId: string
  readonly sourceId: string
  readonly sourceTitle: string
  readonly canonicalUrl: string
  readonly publisher: string
  readonly sourceType: CitationSourceType
  readonly sectionTitle?: string
  readonly sectionHierarchy: readonly string[]
  readonly pageNumber?: number
  readonly topics: readonly string[]
  readonly content: string
  readonly contentHash: string
  readonly charCount: number
  readonly tokenCount: number
  readonly score: number
  readonly rank: number
}

/**
 * Chunk hydration provider interface abstraction.
 */
export interface ChunkHydrationProvider {
  hydrateChunks(
    matches: readonly VectorSearchMatch[]
  ): Promise<readonly HydratedChunk[]>
}

/**
 * Individual chunk selected into the final bounded context, paired with its Citation.
 */
export interface RetrievedContextChunk extends HydratedChunk {
  readonly citation: Citation
}

/**
 * Complete typed semantic retrieval result.
 */
export interface RetrievalResult {
  /** The original validated query */
  readonly query: string
  /** Selected ranked chunks fitting within context budget and diversity rules */
  readonly chunks: readonly RetrievedContextChunk[]
  /** Grounded citation representations derived from real stored metadata */
  readonly citations: readonly Citation[]
  /** Total vector matches identified by Vectorize */
  readonly totalMatches: number
  /** Number of chunks successfully hydrated from D1 */
  readonly hydratedCount: number
  /** Final count of chunks selected into context */
  readonly selectedCount: number
  /** Estimated total token consumption of the selected chunks */
  readonly estimatedTokens: number
  /** Unique source titles represented in the selected context */
  readonly sourcesIncluded: readonly string[]
  /** Total execution duration in milliseconds */
  readonly executionTimeMs: number
  /** Estimated token consumption for query embedding (Math.ceil(queryLength / 4)) */
  readonly estimatedQueryEmbeddingTokens?: number
}

/**
 * Base error for semantic retrieval failures.
 */
export class RetrievalError extends Error {
  readonly code: string
  constructor(message: string, code = 'RETRIEVAL_ERROR') {
    super(message)
    this.name = 'RetrievalError'
    this.code = code
  }
}

export class InvalidQueryError extends RetrievalError {
  constructor(message: string) {
    super(message, 'INVALID_QUERY')
    this.name = 'InvalidQueryError'
  }
}

export class EmbeddingGenerationError extends RetrievalError {
  constructor(message: string) {
    super(message, 'EMBEDDING_FAILED')
    this.name = 'EmbeddingGenerationError'
  }
}

export class VectorSearchError extends RetrievalError {
  constructor(message: string) {
    super(message, 'VECTOR_SEARCH_FAILED')
    this.name = 'VectorSearchError'
  }
}

export class HydrationError extends RetrievalError {
  constructor(message: string) {
    super(message, 'HYDRATION_FAILED')
    this.name = 'HydrationError'
  }
}
