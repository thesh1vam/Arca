/**
 * Q&A Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating conversational Q&A roles, messages,
 * and associated citation or component references.
 */

import { z } from 'zod'
import type { QaMessage, QaRole } from '@/domain'

/**
 * Validation schema for Q&A message author roles.
 */
export const qaRoleSchema: z.ZodType<QaRole> = z.enum(['user', 'assistant', 'system'])

/**
 * Validation schema for an individual Q&A message.
 */
export const qaMessageSchema: z.ZodType<QaMessage> = z.object({
  id: z.string().min(1, 'Message id cannot be empty'),
  role: qaRoleSchema,
  content: z.string(),
  createdAt: z.number(),
  citationIds: z.array(z.string()).optional(),
  referencedComponentIds: z.array(z.string()).optional(),
})
