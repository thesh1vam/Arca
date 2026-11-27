/**
 * Arca Retrieval Context Construction (Phase 5)
 *
 * Assembles a bounded, diverse, and deduplicated context window from hydrated chunks:
 * - Deduplicates identical content hashes or repeated chunk IDs
 * - Applies minimum relevance thresholds and metadata filters
 * - Encourages source and topic diversity without arbitrarily dropping relevant data
 * - Enforces context token budget using a documented deterministic character approximation
 * - Synthesizes grounded Citation objects referencing authentic stored metadata
 */

import type { Citation } from '../domain/citation.ts'
import type {
  HydratedChunk,
  RetrievalQuery,
  RetrievedContextChunk,
} from './types.ts'

export interface ContextConstructionOptions {
  readonly minScore?: number
  readonly filterSourceTypes?: readonly string[]
  readonly filterTopics?: readonly string[]
  readonly maxContextTokens?: number
  readonly maxChunksPerSource?: number
  readonly maxSnippetChars?: number
}

/**
 * Initial operational heuristic score threshold.
 * Note: This is an uncalibrated starting heuristic to prune distant vectors, not an
 * empirically validated semantic relevance threshold.
 */
const DEFAULT_MIN_SCORE = 0.5
const DEFAULT_MAX_CONTEXT_TOKENS = 1500
const DEFAULT_MAX_CHUNKS_PER_SOURCE = 2
const DEFAULT_MAX_SNIPPET_CHARS = 300

/**
 * Deterministically approximates token count from text length.
 * Standard technical English text averages ~4 characters per token.
 */
export function estimateTokenCount(textOrCharCount: string | number): number {
  const chars =
    typeof textOrCharCount === 'string'
      ? textOrCharCount.length
      : textOrCharCount
  return Math.ceil(chars / 4)
}

/**
 * Assembles bounded context chunks and citations from candidate hydrated chunks.
 */
export function constructRetrievalContext(
  chunks: readonly HydratedChunk[],
  queryOptions?: RetrievalQuery
): {
  readonly selectedChunks: readonly RetrievedContextChunk[]
  readonly citations: readonly Citation[]
  readonly totalTokens: number
  readonly sourcesIncluded: readonly string[]
} {
  const minScore = queryOptions?.minScore ?? DEFAULT_MIN_SCORE
  const maxTokens = queryOptions?.maxContextTokens ?? DEFAULT_MAX_CONTEXT_TOKENS
  const maxPerSource =
    queryOptions?.maxChunksPerSource ?? DEFAULT_MAX_CHUNKS_PER_SOURCE
  const filterSourceTypes = queryOptions?.filterSourceTypes
  const filterTopics = queryOptions?.filterTopics
  const maxChunks =
    queryOptions?.topK !== undefined ? Math.max(1, queryOptions.topK) : Infinity

  // 1. Deduplication by chunkId and contentHash (preserving highest-ranking duplicate)
  const seenChunkIds = new Set<string>()
  const seenContentHashes = new Set<string>()
  const deduplicated: HydratedChunk[] = []

  for (const chunk of chunks) {
    if (seenChunkIds.has(chunk.chunkId) || seenContentHashes.has(chunk.contentHash)) {
      continue
    }
    seenChunkIds.add(chunk.chunkId)
    seenContentHashes.add(chunk.contentHash)
    deduplicated.push(chunk)
  }

  // 2. Score thresholding and metadata filtering
  const eligible = deduplicated.filter((chunk) => {
    // Relevance score check
    if (chunk.score < minScore) {
      return false
    }

    // Source typology check
    if (filterSourceTypes && filterSourceTypes.length > 0) {
      if (!filterSourceTypes.includes(chunk.sourceType)) {
        return false
      }
    }

    // Topic intersection check
    if (filterTopics && filterTopics.length > 0) {
      const hasTopicMatch = chunk.topics.some((t) => filterTopics.includes(t))
      if (!hasTopicMatch) {
        return false
      }
    }

    return true
  })

  // 3. Two-pass diversity and context budget allocation
  // Pass 1: Select up to maxChunksPerSource while within token budget
  // Pass 2: Backfill from deferred pool if token budget remains
  const selected: HydratedChunk[] = []
  const deferredPool: HydratedChunk[] = []
  const sourceCounts = new Map<string, number>()
  let currentTokens = 0

  for (const chunk of eligible) {
    if (selected.length >= maxChunks) {
      break
    }
    const chunkTokens = chunk.tokenCount > 0 ? chunk.tokenCount : estimateTokenCount(chunk.charCount)
    const currentSourceCount = sourceCounts.get(chunk.sourceId) ?? 0

    if (currentSourceCount < maxPerSource) {
      if (currentTokens + chunkTokens <= maxTokens) {
        selected.push(chunk)
        sourceCounts.set(chunk.sourceId, currentSourceCount + 1)
        currentTokens += chunkTokens
      }
    } else {
      deferredPool.push(chunk)
    }
  }

  // Pass 2: Backfill from deferred pool to avoid arbitrarily discarding relevant results
  for (const deferred of deferredPool) {
    if (selected.length >= maxChunks) {
      break
    }
    const deferredTokens =
      deferred.tokenCount > 0 ? deferred.tokenCount : estimateTokenCount(deferred.charCount)
    if (currentTokens + deferredTokens <= maxTokens) {
      selected.push(deferred)
      currentTokens += deferredTokens
    }
  }

  // 4. Transform selected chunks into RetrievedContextChunk and authentic Citation records
  const uniqueSources = new Set<string>()
  const selectedChunks: RetrievedContextChunk[] = []
  const citations: Citation[] = []

  for (const chunk of selected) {
    uniqueSources.add(chunk.sourceTitle)

    const snippet = chunk.content.length > DEFAULT_MAX_SNIPPET_CHARS
      ? `${chunk.content.slice(0, DEFAULT_MAX_SNIPPET_CHARS).trim()}...`
      : chunk.content.trim()

    const citation: Citation = {
      id: chunk.chunkId,
      sourceTitle: chunk.sourceTitle,
      documentId: chunk.documentId,
      chunkId: chunk.chunkId,
      sourceType: chunk.sourceType,
      author: chunk.publisher,
      section: chunk.sectionTitle,
      snippet,
      relevanceScore: Math.round(chunk.score * 1000) / 1000,
      metadata: {
        canonicalUrl: chunk.canonicalUrl,
        topics: chunk.topics.join(', '),
      },
    }

    selectedChunks.push({
      ...chunk,
      citation,
    })
    citations.push(citation)
  }

  return {
    selectedChunks,
    citations,
    totalTokens: currentTokens,
    sourcesIncluded: Array.from(uniqueSources),
  }
}
