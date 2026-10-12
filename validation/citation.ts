/**
 * Citation Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating grounding citations, knowledge chunk references,
 * and source document metadata without fabricated URLs.
 */

import { z } from 'zod'
import type { Citation, CitationSourceType } from '@/domain'

/**
 * Validation schema for citation source typology.
 */
export const citationSourceTypeSchema: z.ZodType<CitationSourceType> = z.enum([
  'paper',
  'book',
  'documentation',
  'whitepaper',
  'case-study',
  'article',
  'other',
])

/**
 * Validation schema for grounding citations.
 */
export const citationSchema: z.ZodType<Citation> = z.object({
  id: z.string().min(1, 'Citation id cannot be empty'),
  sourceTitle: z.string().min(1, 'Source title cannot be empty'),
  documentId: z.string().optional(),
  chunkId: z.string().optional(),
  sourceType: citationSourceTypeSchema.optional(),
  author: z.string().optional(),
  section: z.string().optional(),
  snippet: z.string(),
  relevanceScore: z.number().optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
})
