import type { Requirements } from '@/domain'
import { createIdleRequest, type RequestState } from './request'

/**
 * Requirements State Boundary.
 *
 * Dedicated state boundary for structured architectural requirements.
 * Replaces earlier placeholders with the canonical Phase 2.3 Requirements domain model.
 */

/**
 * Backward compatibility alias for the Phase 2.2 placeholder.
 * Canonical domain type is now Requirements.
 */
export type RequirementsPlaceholder = Requirements

export interface RequirementsState {
  readonly requirements: Requirements | null
  readonly hasRequirements: boolean
  readonly request: RequestState
}

export const initialRequirementsState: RequirementsState = {
  requirements: null,
  hasRequirements: false,
  request: createIdleRequest(),
}

