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

    const targetTopK = Math.max(1, Math.min(options.topK ?? 5, 20))
    const minScore = Math.max(0, Math.min(options.minScore ?? 0.5, 1))

    // 2. Query embedding generation
    const estimatedQueryEmbeddingTokens = Math.ceil(cleanQuery.length / 4)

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

    // 3. Vectorize nearest-neighbor search with bounded adaptive candidate over-fetching
    // To protect recall against retained orphan vectors (vectors whose corresponding D1 chunks
    // belong to inactive/superseded generations or were deleted/uncommitted), we query an
    // over-provisioned candidate pool rather than exactly targetTopK.
    // Round 1 (Initial Pool): min(max(targetTopK * 3, 15), 50).
    const initialFetchK = Math.min(Math.max(targetTopK * 3, 15), 50)
    let matches = await this.vectorSearchProvider.search(queryVector, {
      topK: initialFetchK,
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
    let hydratedChunks = await this.hydrationProvider.hydrateChunks(matches)

    // Round 2 (Bounded Expansion, conditional only):
    // If valid active hydrated chunks are fewer than targetTopK, AND Vectorize returned
    // the full initialFetchK batch (indicating deeper candidates may exist in the index),
    // execute at most ONE expansion query up to the strict maximum query budget (100).
    const MAX_QUERY_BUDGET = 100
    if (
      hydratedChunks.length < targetTopK &&
      matches.length === initialFetchK &&
      initialFetchK < MAX_QUERY_BUDGET
    ) {
      const expandedMatches = await this.vectorSearchProvider.search(queryVector, {
        topK: MAX_QUERY_BUDGET,
        filterSourceId: options.filterSourceId,
      })

      const seenMatchIds = new Set(matches.map((m) => m.id))
      const newMatches = expandedMatches.filter((m) => !seenMatchIds.has(m.id))

      if (newMatches.length > 0) {
        const newlyHydrated = await this.hydrationProvider.hydrateChunks(newMatches)
        if (newlyHydrated.length > 0) {
          // Merge and preserve strict Vectorize score descending rank order with deterministic chunkId tie-break
          const merged = [...hydratedChunks, ...newlyHydrated].sort((a, b) => {
            if (b.score !== a.score) {
              return b.score - a.score
            }
            return a.chunkId.localeCompare(b.chunkId)
          })
          hydratedChunks = merged.map((chunk, idx) => ({
            ...chunk,
            rank: idx + 1,
          }))
        }
      }

      matches = expandedMatches
    }

    // 5. Context construction: deduplication, filtering, source diversity, and token budgeting
    const { selectedChunks, citations, totalTokens, sourcesIncluded } =
      constructRetrievalContext(hydratedChunks, {
        ...options,
        topK: targetTopK,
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
