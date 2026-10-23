/**
 * API Request Contracts Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating API request payloads for:
 * 1. Architecture generation (POST /api/architecture/generate)
 * 2. Component explanation (POST /api/component/explain)
 * 3. Architecture-aware Q&A (POST /api/qa)
 */

import { z } from 'zod'
import type {
  ComponentExplanationFocus,
  ExplainComponentRequest,
  ExplainComponentResponse,
  GenerateArchitectureOptions,
  GenerateArchitectureRequest,
  QaRequest,
} from '@/contracts'
import { architectureSchema } from './architecture.ts'
import { citationSchema } from './citation.ts'
import { qaMessageSchema } from './qa.ts'
import { requirementsSchema } from './requirements.ts'

/**
 * Validation schema for architecture generation options.
 */
export const generateArchitectureOptionsSchema: z.ZodType<GenerateArchitectureOptions> = z.object({
  targetEnvironment: z.string().optional(),
  primaryOptimization: z.enum(['performance', 'cost', 'simplicity', 'high-availability']).optional(),
  includeCitations: z.boolean().optional(),
})

/**
 * Validation schema for architecture generation requests (POST /api/architecture/generate).
 */
export const generateArchitectureRequestSchema: z.ZodType<GenerateArchitectureRequest> = z.object({
  requirements: requirementsSchema,
  options: generateArchitectureOptionsSchema.optional(),
})

/**
 * Validation schema for component explanation focus areas.
 */
export const componentExplanationFocusSchema: z.ZodType<ComponentExplanationFocus> = z.enum([
  'overview',
  'rationale',
  'trade-offs',
  'alternatives',
  'failure-modes',
  'all',
])

/**
 * Validation schema for component explanation requests (POST /api/component/explain).
 */
export const explainComponentRequestSchema: z.ZodType<ExplainComponentRequest> = z.object({
  componentId: z.string().min(1, 'Target componentId cannot be empty'),
  architecture: architectureSchema,
  focus: componentExplanationFocusSchema.optional(),
  query: z.string().max(1000, 'Query cannot exceed 1000 characters').optional(),
  forceGeneration: z.boolean().optional(),
})

/**
 * Validation schema for component explanation responses (POST /api/component/explain).
 */
export const explainComponentResponseSchema: z.ZodType<ExplainComponentResponse> = z.object({
  componentId: z.string().min(1, 'Component id cannot be empty'),
  explanation: z.string().min(1, 'Explanation content cannot be empty'),
  citations: z.array(citationSchema),
  relatedComponentIds: z.array(z.string()).optional(),
})

/**
 * Validation schema for architecture-aware Q&A requests (POST /api/qa).
 */
export const qaRequestSchema: z.ZodType<QaRequest> = z.object({
  question: z.string().min(1, 'Question cannot be empty'),
  architecture: architectureSchema,
  selectedComponentId: z.string().nullable().optional(),
  conversationHistory: z.array(qaMessageSchema).optional(),
})

/**
 * Inferred TypeScript types from the request schemas, structurally identical
 * to their corresponding canonical API contract types.
 */
export type ValidatedGenerateArchitectureRequest = z.infer<typeof generateArchitectureRequestSchema>
export type ValidatedExplainComponentRequest = z.infer<typeof explainComponentRequestSchema>
export type ValidatedExplainComponentResponse = z.infer<typeof explainComponentResponseSchema>
export type ValidatedQaRequest = z.infer<typeof qaRequestSchema>

