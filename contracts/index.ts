/**
 * Canonical API Contract Boundaries (Phase 2.4)
 *
 * Single entry point for typed HTTP communication contracts between
 * the Arca frontend and edge backend:
 * - Uniform API Error responses & status codes
 * - Architecture Generation (POST /api/architecture/generate)
 * - Component Explanation (POST /api/component/explain)
 * - Architecture-Aware Q&A (POST /api/qa)
 */

// Error Contract
export * from './error'

// Architecture Generation Contract
export * from './architecture'

// Component Explanation Contract
export * from './explain'

// Architecture-Aware Q&A Contract
export * from './qa'
