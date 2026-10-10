import { createIdleRequest, type RequestState } from './request'

/**
 * Requirements State Boundary.
 *
 * Dedicated state boundary for structured architectural requirements.
 * Capable of holding future extracted or authored requirements without
 * prematurely implementing the Phase 2.3 canonical domain schemas.
 */

/**
 * Minimal placeholder for future structured requirements.
 * NOTE: Canonical domain types will be defined in Phase 2.3.
 */
export interface RequirementsPlaceholder {
  readonly rawInput?: string
  readonly structured?: Record<string, unknown>
}

export interface RequirementsState {
  readonly requirements: RequirementsPlaceholder | null
  readonly hasRequirements: boolean
  readonly request: RequestState
}

export const initialRequirementsState: RequirementsState = {
  requirements: null,
  hasRequirements: false,
  request: createIdleRequest(),
}
