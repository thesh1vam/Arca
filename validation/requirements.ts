/**
 * Requirements Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating structured requirements, priorities,
 * categories, engineering constraints, and foundational assumptions.
 */

import { z } from 'zod'
import type {
  AssumptionItem,
  ConstraintCategory,
  FunctionalRequirement,
  NonFunctionalCategory,
  NonFunctionalRequirement,
  RequirementPriority,
  Requirements,
  ScaleParameters,
  StructuredAssumption,
  SystemConstraint,
} from '../domain/index.ts'

import { DOMAIN_LIMITS } from '../domain/index.ts'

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
  id: z.string().min(1, 'Functional requirement id cannot be empty').max(100),
  description: z
    .string()
    .min(1, 'Functional requirement description cannot be empty')
    .max(DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS, `Functional requirement description cannot exceed ${DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS} characters`),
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
  id: z.string().min(1, 'Non-functional requirement id cannot be empty').max(100),
  category: nonFunctionalCategorySchema,
  description: z
    .string()
    .min(1, 'Non-functional requirement description cannot be empty')
    .max(DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS, `Non-functional requirement description cannot exceed ${DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS} characters`),
  target: z.string().max(500).optional(),
  metric: z.string().max(200).optional(),
  tolerance: z.string().max(200).optional(),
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
  id: z.string().min(1, 'System constraint id cannot be empty').max(100),
  description: z
    .string()
    .min(1, 'System constraint description cannot be empty')
    .max(DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS, `System constraint description cannot exceed ${DOMAIN_LIMITS.MAX_REQUIREMENT_DESCRIPTION_CHARS} characters`),
  category: constraintCategorySchema.optional(),
  rationale: z.string().max(500).optional(),
})

/**
 * Validation schema for structured architectural assumptions.
 */
export const structuredAssumptionSchema: z.ZodType<StructuredAssumption> = z.object({
  id: z.string().max(100).optional(),
  category: z.string().max(100).optional(),
  description: z
    .string()
    .min(1, 'Assumption description cannot be empty')
    .max(DOMAIN_LIMITS.MAX_ASSUMPTION_CHARS, `Assumption cannot exceed ${DOMAIN_LIMITS.MAX_ASSUMPTION_CHARS} characters`),
  impact: z.string().max(500).optional(),
  validationApproach: z.string().max(500).optional(),
})

/**
 * Validation schema for an assumption item (either plain string or structured object).
 */
export const assumptionItemSchema: z.ZodType<AssumptionItem> = z.union([
  z
    .string()
    .max(DOMAIN_LIMITS.MAX_ASSUMPTION_CHARS, `Assumption cannot exceed ${DOMAIN_LIMITS.MAX_ASSUMPTION_CHARS} characters`),
  structuredAssumptionSchema,
])

/**
 * Validation schema for architectural scale parameters.
 */
export const scaleParametersSchema: z.ZodType<ScaleParameters> = z.object({
  dailyActiveUsers: z
    .union([z.string().max(100), z.number().finite().min(0).max(10_000_000_000)])
    .optional(),
  peakThroughput: z
    .union([z.string().max(100), z.number().finite().min(0).max(1_000_000_000)])
    .optional(),
  storageGrowth: z.string().max(100).optional(),
})

/**
 * Canonical Requirements validation schema.
 */
export const requirementsSchema: z.ZodType<Requirements> = z.object({
  id: z.string().min(1, 'Requirements id cannot be empty').max(100),
  systemName: z
    .string()
    .min(1, 'System name cannot be empty')
    .max(DOMAIN_LIMITS.MAX_SYSTEM_NAME_CHARS, `System name cannot exceed ${DOMAIN_LIMITS.MAX_SYSTEM_NAME_CHARS} characters`),
  description: z
    .string()
    .min(1, 'System description cannot be empty')
    .max(DOMAIN_LIMITS.MAX_SYSTEM_DESCRIPTION_CHARS, `System description cannot exceed ${DOMAIN_LIMITS.MAX_SYSTEM_DESCRIPTION_CHARS} characters`),
  functionalRequirements: z
    .array(functionalRequirementSchema)
    .max(DOMAIN_LIMITS.MAX_FUNCTIONAL_REQUIREMENTS_COUNT, `Functional requirements cannot exceed ${DOMAIN_LIMITS.MAX_FUNCTIONAL_REQUIREMENTS_COUNT}`),
  nonFunctionalRequirements: z
    .array(nonFunctionalRequirementSchema)
    .max(DOMAIN_LIMITS.MAX_NON_FUNCTIONAL_REQUIREMENTS_COUNT, `Non-functional requirements cannot exceed ${DOMAIN_LIMITS.MAX_NON_FUNCTIONAL_REQUIREMENTS_COUNT}`),
  constraints: z
    .array(systemConstraintSchema)
    .max(DOMAIN_LIMITS.MAX_CONSTRAINTS_COUNT, `Constraints cannot exceed ${DOMAIN_LIMITS.MAX_CONSTRAINTS_COUNT}`),
  assumptions: z
    .array(assumptionItemSchema)
    .max(DOMAIN_LIMITS.MAX_ASSUMPTIONS_COUNT, `Assumptions cannot exceed ${DOMAIN_LIMITS.MAX_ASSUMPTIONS_COUNT}`),
  scale: scaleParametersSchema.optional(),
  rawInput: z.string().max(10000, 'Raw input cannot exceed 10000 characters').optional(),
  createdAt: z.number().finite().nonnegative().optional(),
})
