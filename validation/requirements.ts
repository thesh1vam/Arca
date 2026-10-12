/**
 * Requirements Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating structured requirements, priorities,
 * categories, engineering constraints, and foundational assumptions.
 */

import { z } from 'zod'
import type {
  ConstraintCategory,
  FunctionalRequirement,
  NonFunctionalCategory,
  NonFunctionalRequirement,
  RequirementPriority,
  Requirements,
  SystemConstraint,
} from '@/domain'

/**
 * Validation schema for requirement priority levels.
 */
export const requirementPrioritySchema: z.ZodType<RequirementPriority> = z.enum([
  'must-have',
  'should-have',
  'could-have',
  'wont-have',
])

/**
 * Validation schema for an individual functional requirement.
 */
export const functionalRequirementSchema: z.ZodType<FunctionalRequirement> = z.object({
  id: z.string().min(1, 'Functional requirement id cannot be empty'),
  description: z.string().min(1, 'Functional requirement description cannot be empty'),
  priority: requirementPrioritySchema.optional(),
})

/**
 * Validation schema for non-functional requirement categories.
 */
export const nonFunctionalCategorySchema: z.ZodType<NonFunctionalCategory> = z.enum([
  'latency',
  'throughput',
  'availability',
  'consistency',
  'scalability',
  'durability',
  'security',
  'cost',
  'compliance',
  'other',
])

/**
 * Validation schema for non-functional system attributes.
 */
export const nonFunctionalRequirementSchema: z.ZodType<NonFunctionalRequirement> = z.object({
  id: z.string().min(1, 'Non-functional requirement id cannot be empty'),
  category: nonFunctionalCategorySchema,
  description: z.string().min(1, 'Non-functional requirement description cannot be empty'),
  target: z.string().optional(),
})

/**
 * Validation schema for architectural constraint categories.
 */
export const constraintCategorySchema: z.ZodType<ConstraintCategory> = z.enum([
  'technical',
  'business',
  'regulatory',
  'cost',
  'operational',
  'other',
])

/**
 * Validation schema for an immutable system constraint.
 */
export const systemConstraintSchema: z.ZodType<SystemConstraint> = z.object({
  id: z.string().min(1, 'System constraint id cannot be empty'),
  description: z.string().min(1, 'System constraint description cannot be empty'),
  category: constraintCategorySchema.optional(),
})

/**
 * Canonical Requirements validation schema.
 */
export const requirementsSchema: z.ZodType<Requirements> = z.object({
  id: z.string().min(1, 'Requirements id cannot be empty'),
  systemName: z.string().min(1, 'System name cannot be empty'),
  description: z.string().min(1, 'System description cannot be empty'),
  functionalRequirements: z.array(functionalRequirementSchema),
  nonFunctionalRequirements: z.array(nonFunctionalRequirementSchema),
  constraints: z.array(systemConstraintSchema),
  assumptions: z.array(z.string()),
  rawInput: z.string().optional(),
  createdAt: z.number().optional(),
})
