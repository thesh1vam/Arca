/**
 * Architecture Generation API Contract (Phase 2.4)
 *
 * Defines the contract boundary for synthesizing distributed system architectures
 * from structured requirements and generation options.
 *
 * Route: POST /api/architecture/generate
 * Lifecycle: Synchronous HTTP request-response. Client tracks async status
 *            via RequestState ('idle' -> 'pending' -> 'success' | 'error').
 */

import type { Architecture, Citation, Requirements } from '@/domain'

/**
 * Endpoint route constant for architecture generation.
 */
export const ARCHITECTURE_GENERATE_ROUTE = '/api/architecture/generate' as const

/**
 * HTTP method constant for architecture generation.
 */
export const ARCHITECTURE_GENERATE_METHOD = 'POST' as const

/**
 * Configuration options tailoring architecture synthesis.
 */
export interface GenerateArchitectureOptions {
  /** Target cloud or runtime deployment environment (e.g. 'cloudflare-workers', 'cloud-native', 'multi-cloud') */
  readonly targetEnvironment?: string
  /** Primary architectural optimization goal */
  readonly primaryOptimization?: 'performance' | 'cost' | 'simplicity' | 'high-availability'
  /** Whether to ground synthesis with RAG knowledge chunk citations */
  readonly includeCitations?: boolean
}

/**
 * Request payload for POST /api/architecture/generate.
 */
export interface GenerateArchitectureRequest {
  /** Structured system requirements guiding architecture generation */
  readonly requirements: Requirements
  /** Optional generation flags and target constraints */
  readonly options?: GenerateArchitectureOptions
}

/**
 * Successful response payload for POST /api/architecture/generate (HTTP 200).
 */
export interface GenerateArchitectureResponse {
  /** The synthesized architecture model */
  readonly architecture: Architecture
  /** Supporting citations grounding architectural choices and components */
  readonly citations: readonly Citation[]
}
