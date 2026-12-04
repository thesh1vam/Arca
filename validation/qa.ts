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
  id: z.string().min(1, 'Message id cannot be empty').max(128, 'Message id cannot exceed 128 characters'),
  role: qaRoleSchema,
  content: z.string().max(8000, 'Message content cannot exceed 8000 characters'),
  createdAt: z.number().finite().nonnegative(),
  citationIds: z.array(z.string().max(128)).max(50).optional(),
  referencedComponentIds: z.array(z.string().max(128)).max(50).optional(),
})
