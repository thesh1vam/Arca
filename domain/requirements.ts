/**
 * Canonical Requirements Domain Model (Phase 2.3)
 *
 * Defines the structured requirements capturing the system being designed,
 * its overarching description, functional & non-functional expectations,
 * engineering constraints, and foundational assumptions.
 */

export type RequirementPriority =
  | 'must-have'
  | 'should-have'
  | 'could-have'
  | 'wont-have'

/**
 * An individual functional requirement outlining a required system behavior or capability.
 */
export interface FunctionalRequirement {
  readonly id: string
  readonly description: string
  readonly priority?: RequirementPriority
}

export type NonFunctionalCategory =
  | 'latency'
  | 'throughput'
  | 'availability'
  | 'consistency'
  | 'scalability'
  | 'durability'
  | 'security'
  | 'cost'
  | 'compliance'
  | 'other'

/**
 * A measurable or qualitative non-functional requirement defining system quality attributes.
 */
export interface NonFunctionalRequirement {
  readonly id: string
  readonly category: NonFunctionalCategory
  readonly description: string
  readonly target?: string
}

export type ConstraintCategory =
  | 'technical'
  | 'business'
  | 'regulatory'
  | 'cost'
  | 'operational'
  | 'other'

/**
 * An immutable engineering, operational, or business constraint governing the architecture.
 */
export interface SystemConstraint {
  readonly id: string
  readonly description: string
  readonly category?: ConstraintCategory
}

/**
 * Canonical Requirements entity representing the analyzed or author-defined system scope.
 */
export interface Requirements {
  readonly id: string
  readonly systemName: string
  readonly description: string
  readonly functionalRequirements: readonly FunctionalRequirement[]
  readonly nonFunctionalRequirements: readonly NonFunctionalRequirement[]
  readonly constraints: readonly SystemConstraint[]
  readonly assumptions: readonly string[]
  readonly rawInput?: string
  readonly createdAt?: number
}
