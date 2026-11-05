/**
 * Arca Semantic Retriever Orchestrator (Phase 5)
 *
 * Coordinates end-to-end semantic retrieval for system architecture queries:
 * User query → Workers AI embedding → Vectorize top-K search → D1 hydration →
 * deduplication & filtering → source diversity → bounded context → typed retrieval result.
 */

import type { EmbeddingProvider } from '../ingestion/embeddings.ts'
import { constructRetrievalContext } from './context.ts'
import { GenerationProviderError } from '../generation/types.ts'
import {
  EmbeddingGenerationError,
  InvalidQueryError,
} from './types.ts'
import type {
  ChunkHydrationProvider,
  RetrievalQuery,
  RetrievalResult,
  VectorSearchProvider,
} from './types.ts'

export interface SemanticRetrieverDependencies {
  readonly embeddingProvider: EmbeddingProvider
  readonly vectorSearchProvider: VectorSearchProvider
  readonly hydrationProvider: ChunkHydrationProvider
}

/**
 * End-to-end Semantic Retriever implementation.
 */
export class SemanticRetriever {
  private readonly embeddingProvider: EmbeddingProvider
  private readonly vectorSearchProvider: VectorSearchProvider
  private readonly hydrationProvider: ChunkHydrationProvider
  lastEstimatedQueryTokens?: number

  constructor(deps: SemanticRetrieverDependencies) {
    this.embeddingProvider = deps.embeddingProvider
    this.vectorSearchProvider = deps.vectorSearchProvider
    this.hydrationProvider = deps.hydrationProvider
  }

  /**
   * Executes semantic retrieval for a query string or structured RetrievalQuery.
   */
  async retrieve(queryInput: RetrievalQuery | string): Promise<RetrievalResult> {
    const startTime = Date.now()

    // 1. Normalize and validate input query
    const options: RetrievalQuery =
      typeof queryInput === 'string' ? { query: queryInput } : queryInput

    const cleanQuery = options.query?.trim() ?? ''
    if (!cleanQuery) {
      throw new InvalidQueryError('Query cannot be empty or whitespace.')
    }
    if (cleanQuery.length > 2000) {
      throw new InvalidQueryError(
        'Query exceeds maximum allowed length of 2000 characters.'
      )
    }

    const topK = Math.max(1, Math.min(options.topK ?? 5, 20))
    const minScore = Math.max(0, Math.min(options.minScore ?? 0.5, 1))

    // 2. Query embedding generation
    const estimatedQueryEmbeddingTokens = Math.ceil(cleanQuery.length / 4)
    this.lastEstimatedQueryTokens = estimatedQueryEmbeddingTokens

    let vectors: readonly number[][]
    try {
      vectors = await this.embeddingProvider.generateEmbeddings([cleanQuery])
    } catch (err) {
      if (err instanceof GenerationProviderError) {
        throw err
      }
      throw new EmbeddingGenerationError(
        `Failed to generate query embedding: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const queryVector = vectors[0]
    if (!queryVector || queryVector.length !== this.embeddingProvider.dimensions) {
      throw new EmbeddingGenerationError(
        `Generated vector dimensions (${queryVector?.length ?? 0}) do not match expected dimensions (${this.embeddingProvider.dimensions}).`
      )
    }

    for (const val of queryVector) {
      if (!Number.isFinite(val)) {
        throw new EmbeddingGenerationError(
          'Generated vector contains invalid or non-finite numerical components.'
        )
      }
    }

    // 3. Vectorize top-K nearest-neighbor search
    const matches = await this.vectorSearchProvider.search(queryVector, {
      topK,
      filterSourceId: options.filterSourceId,
    })

    if (matches.length === 0) {
      return {
        query: cleanQuery,
        chunks: [],
        citations: [],
        totalMatches: 0,
        hydratedCount: 0,
        selectedCount: 0,
        estimatedTokens: 0,
        sourcesIncluded: [],
        executionTimeMs: Date.now() - startTime,
        estimatedQueryEmbeddingTokens,
      }
    }

    // 4. D1 chunk content and metadata hydration (rank-preserving)
    const hydratedChunks = await this.hydrationProvider.hydrateChunks(matches)

    // 5. Context construction: deduplication, filtering, source diversity, and token budgeting
    const { selectedChunks, citations, totalTokens, sourcesIncluded } =
      constructRetrievalContext(hydratedChunks, {
        ...options,
        topK,
        minScore,
      })

    return {
      query: cleanQuery,
      chunks: selectedChunks,
      citations,
      totalMatches: matches.length,
      hydratedCount: hydratedChunks.length,
      selectedCount: selectedChunks.length,
      estimatedTokens: totalTokens,
      sourcesIncluded,
      executionTimeMs: Date.now() - startTime,
      estimatedQueryEmbeddingTokens,
    }
  }
}
