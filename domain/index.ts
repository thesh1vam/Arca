/**
 * Canonical Domain Model Boundary (Phase 2.3)
 *
 * Single source of truth for all domain concepts in Arca:
 * - Requirements (system description, functional, non-functional, constraints, assumptions)
 * - Architecture (components, connections, data flows, risks, grounding citations)
 * - Grounding Citations (source metadata, snippets, chunk references)
 * - Architecture-Aware Q&A (roles, message structures)
 */

// Requirements
export * from './requirements'

// Citations
export * from './citation'

// Architecture & Graph Model
export * from './architecture'

// Q&A Model
export * from './qa'
