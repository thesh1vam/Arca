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
  QaResponse,
} from '@/contracts'
import { architectureSchema } from './architecture.ts'
import { citationSchema } from './citation.ts'
import { qaMessageSchema } from './qa.ts'
import { requirementsSchema } from './requirements.ts'

/**
 * Validation schema for architecture generation options.
 */
export const generateArchitectureOptionsSchema: z.ZodType<GenerateArchitectureOptions> = z.object({
  targetEnvironment: z.string().max(256, 'Target environment cannot exceed 256 characters').optional(),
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
  componentId: z
    .string()
    .min(1, 'Target componentId cannot be empty')
    .max(128, 'Component id cannot exceed 128 characters'),
  architecture: architectureSchema,
  focus: componentExplanationFocusSchema.optional(),
  query: z.string().max(1000, 'Query cannot exceed 1000 characters').optional(),
  forceGeneration: z.boolean().optional(),
})

/**
 * Validation schema for component explanation responses (POST /api/component/explain).
 */
export const explainComponentResponseSchema: z.ZodType<ExplainComponentResponse> = z.object({
  componentId: z
    .string()
    .min(1, 'Component id cannot be empty')
    .max(128, 'Component id cannot exceed 128 characters'),
  explanation: z
    .string()
    .min(1, 'Explanation content cannot be empty')
    .max(32000, 'Explanation content cannot exceed 32000 characters'),
  citations: z.array(citationSchema).max(50),
  relatedComponentIds: z.array(z.string().max(128)).max(50).optional(),
})

/**
 * Validation schema for architecture-aware Q&A requests (POST /api/qa).
 */
export const qaRequestSchema: z.ZodType<QaRequest> = z.object({
  question: z
    .string()
    .trim()
    .min(1, 'Question cannot be empty')
    .max(2000, 'Question cannot exceed 2000 characters'),
  architecture: architectureSchema,
  selectedComponentId: z
    .string()
    .max(128, 'Selected component id cannot exceed 128 characters')
    .nullable()
    .optional(),
  conversationHistory: z
    .array(qaMessageSchema)
    .max(30, 'Conversation history cannot exceed 30 messages')
    .optional(),
})

/**
 * Validation schema for architecture-aware Q&A responses (POST /api/qa).
 */
export const qaResponseSchema: z.ZodType<QaResponse> = z.object({
  answer: z
    .string()
    .min(1, 'Answer content cannot be empty')
    .max(32000, 'Answer content cannot exceed 32000 characters'),
  message: qaMessageSchema,
  citations: z.array(citationSchema).max(50),
  referencedComponentIds: z.array(z.string().max(128)).max(50).optional(),
})

/**
 * Inferred TypeScript types from the request schemas, structurally identical
 * to their corresponding canonical API contract types.
 */
export type ValidatedGenerateArchitectureRequest = z.infer<typeof generateArchitectureRequestSchema>
export type ValidatedExplainComponentRequest = z.infer<typeof explainComponentRequestSchema>
export type ValidatedExplainComponentResponse = z.infer<typeof explainComponentResponseSchema>
export type ValidatedQaRequest = z.infer<typeof qaRequestSchema>
export type ValidatedQaResponse = z.infer<typeof qaResponseSchema>


