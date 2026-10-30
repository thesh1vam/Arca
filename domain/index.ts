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
export * from './requirements.ts'

// Citations
export * from './citation.ts'

// Architecture & Graph Model
export * from './architecture.ts'

// Q&A Model
export * from './qa.ts'

// Resource & Complexity Limits
export * from './limits.ts'
