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
  id: z.string().min(1, 'Citation id cannot be empty').max(128, 'Citation id cannot exceed 128 characters'),
  sourceTitle: z.string().min(1, 'Source title cannot be empty').max(300, 'Source title cannot exceed 300 characters'),
  documentId: z.string().max(128).optional(),
  chunkId: z.string().max(128).optional(),
  sourceType: citationSourceTypeSchema.optional(),
  author: z.string().max(200).optional(),
  section: z.string().max(300).optional(),
  snippet: z.string().max(4000, 'Citation snippet cannot exceed 4000 characters'),
  relevanceScore: z.number().finite().min(0).max(1000).optional(),
  metadata: z
    .record(
      z.string().max(100),
      z.union([z.string().max(1000), z.number().finite(), z.boolean()])
    )
    .refine((rec) => Object.keys(rec).length <= 30 && JSON.stringify(rec).length <= 8000, {
      message: 'Citation metadata cannot exceed 30 entries or 8000 serialized characters',
    })
    .optional(),
})
