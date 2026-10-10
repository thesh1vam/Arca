import { createIdleRequest, type RequestState } from './request'

/**
 * Architecture State Boundary.
 *
 * Dedicated state boundary for generated architecture models.
 * Conceptually owns:
 * - Architecture result presence and payload
 * - Architecture lifecycle and generation request state
 *
 * NOTE: Canonical graph schemas, components, connections, and React Flow
 * representations will be defined in Phase 2.3.
 */

/**
 * Minimal placeholder for future generated architecture.
 * NOTE: Canonical architecture types and graph models will be defined in Phase 2.3.
 */
export interface ArchitecturePlaceholder {
  readonly id: string
  readonly name?: string
  readonly version?: string
  readonly [key: string]: unknown
}

export interface ArchitectureState {
  readonly architecture: ArchitecturePlaceholder | null
  readonly hasArchitecture: boolean
  readonly generationRequest: RequestState
}

export const initialArchitectureState: ArchitectureState = {
  architecture: null,
  hasArchitecture: false,
  generationRequest: createIdleRequest(),
}
