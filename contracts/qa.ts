/**
 * Architecture-Aware Q&A API Contract (Phase 2.4)
 *
 * Defines the contract boundary for conversational inquiry over a synthesized
 * architecture, optionally scoped to a selected component and supported by knowledge citations.
 *
 * Route: POST /api/qa
 * Lifecycle: Synchronous HTTP request-response. Client tracks async status
 *            via RequestState ('idle' -> 'pending' -> 'success' | 'error').
 */

import type { Architecture, Citation, QaMessage } from '@/domain'

/**
 * Endpoint route constant for architecture-aware Q&A.
 */
export const QA_ROUTE = '/api/qa' as const

/**
 * HTTP method constant for architecture-aware Q&A.
 */
export const QA_METHOD = 'POST' as const

/**
 * Request payload for POST /api/qa.
 */
export interface QaRequest {
  /** The question or prompt submitted by the user */
  readonly question: string
  /** The complete architecture model providing grounding context */
  readonly architecture: Architecture
  /** Optional identifier of the actively selected component to focus the answer */
  readonly selectedComponentId?: string | null
  /** Prior conversation messages required to maintain conversational context */
  readonly conversationHistory?: readonly QaMessage[]
}

/**
 * Successful response payload for POST /api/qa (HTTP 200).
 */
export interface QaResponse {
  /** Textual answer synthesized with architecture awareness and literature grounding */
  readonly answer: string
  /** Canonical assistant QaMessage object ready for immediate addition to Q&A history */
  readonly message: QaMessage
  /** Knowledge citations directly supporting or cited within the answer */
  readonly citations: readonly Citation[]
  /** Identifiers of architecture components explicitly discussed in the answer */
  readonly referencedComponentIds?: readonly string[]
}
