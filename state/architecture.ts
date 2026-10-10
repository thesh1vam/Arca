import type { Architecture } from '@/domain'
import { createIdleRequest, type RequestState } from './request'

/**
 * Architecture State Boundary.
 *
 * Dedicated state boundary for generated architecture models.
 * Replaces earlier placeholders with the canonical Phase 2.3 Architecture domain model.
 */

/**
 * Backward compatibility alias for the Phase 2.2 placeholder.
 * Canonical domain type is now Architecture.
 */
export type ArchitecturePlaceholder = Architecture

export interface ArchitectureState {
  readonly architecture: Architecture | null
  readonly hasArchitecture: boolean
  readonly generationRequest: RequestState
}

export const initialArchitectureState: ArchitectureState = {
  architecture: null,
  hasArchitecture: false,
  generationRequest: createIdleRequest(),
}

