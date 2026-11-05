/**
 * Semantic Retrieval Runtime Validation Schemas (Phase 5)
 *
 * Runtime Zod schemas validating semantic retrieval queries, options,
 * and result payloads.
 */

import { z } from 'zod'
import { citationSchema, citationSourceTypeSchema } from './citation.ts'
import type { RetrievalQuery, RetrievalResult } from '../retrieval/types.ts'

/**
 * Validation schema for semantic retrieval queries.
 */
export const retrievalQuerySchema: z.ZodType<RetrievalQuery> = z.object({
  query: z
    .string()
    .trim()
    .min(1, 'Query cannot be empty')
    .max(2000, 'Query cannot exceed 2000 characters'),
  topK: z.number().int().min(1).max(20).optional(),
  minScore: z.number().min(0).max(1).optional(),
  filterSourceId: z.string().optional(),
  filterSourceTypes: z.array(citationSourceTypeSchema).optional(),
  filterTopics: z.array(z.string()).optional(),
  maxContextTokens: z.number().int().min(50).max(8000).optional(),
  maxChunksPerSource: z.number().int().min(1).max(10).optional(),
})

/**
 * Validation schema for complete retrieval result payload.
 */
export const retrievalResultSchema: z.ZodType<RetrievalResult> = z.object({
  query: z.string(),
  chunks: z.array(
    z.object({
      chunkId: z.string(),
      documentId: z.string(),
      sourceId: z.string(),
      sourceTitle: z.string(),
      canonicalUrl: z.string().url(),
      publisher: z.string(),
      sourceType: citationSourceTypeSchema,
      sectionTitle: z.string().optional(),
      sectionHierarchy: z.array(z.string()),
      pageNumber: z.number().optional(),
      topics: z.array(z.string()),
      content: z.string(),
      contentHash: z.string(),
      charCount: z.number(),
      tokenCount: z.number(),
      score: z.number(),
      rank: z.number(),
      citation: citationSchema,
    })
  ),
  citations: z.array(citationSchema),
  totalMatches: z.number(),
  hydratedCount: z.number(),
  selectedCount: z.number(),
  estimatedTokens: z.number(),
  sourcesIncluded: z.array(z.string()),
  executionTimeMs: z.number(),
  estimatedQueryEmbeddingTokens: z.number().optional(),
})
