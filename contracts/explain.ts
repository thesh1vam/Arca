/**
 * Component Explanation API Contract (Phase 2.4)
 *
 * Defines the contract boundary for retrieving deep, grounded architectural
 * explanations for a selected component within an architecture model.
 *
 * Route: POST /api/component/explain
 * Lifecycle: Synchronous HTTP request-response. Client tracks async status
 *            via RequestState ('idle' -> 'pending' -> 'success' | 'error').
 */

import type { Architecture, Citation } from '@/domain'

/**
 * Endpoint route constant for component explanation.
 */
export const COMPONENT_EXPLAIN_ROUTE = '/api/component/explain' as const

/**
 * HTTP method constant for component explanation.
 */
export const COMPONENT_EXPLAIN_METHOD = 'POST' as const

/**
 * Optional topical focus for the component explanation.
 */
export type ComponentExplanationFocus =
  | 'overview'
  | 'rationale'
  | 'trade-offs'
  | 'alternatives'
  | 'failure-modes'
  | 'all'

/**
 * Request payload for POST /api/component/explain.
 */
export interface ExplainComponentRequest {
  /** Stable identifier of the target component within the architecture */
  readonly componentId: string
  /** The architecture context containing the component, its connections, and topology */
  readonly architecture: Architecture
  /** Optional topical focus restricting or emphasizing specific facets */
  readonly focus?: ComponentExplanationFocus
  /** Optional specific user inquiry about this component */
  readonly query?: string
  /** Optional flag explicitly requesting deep literature retrieval and generation */
  readonly forceGeneration?: boolean
}

/**
 * Successful response payload for POST /api/component/explain (HTTP 200).
 */
export interface ExplainComponentResponse {
  /** Stable identifier of the explained component */
  readonly componentId: string
  /** Comprehensive markdown explanation grounded in system design literature and context */
  readonly explanation: string
  /** Citations from knowledge sources grounding the explanation */
  readonly citations: readonly Citation[]
  /** Identifiers of neighboring components referenced in the explanation */
  readonly relatedComponentIds?: readonly string[]
}
