/**
 * Canonical Validation Boundaries (Phase 2.5)
 *
 * Single entry point for runtime Zod validation schemas and error mappers:
 * - Domain Schemas (Requirements, Citations, Architecture, Components, Connections, Flows, Risks, Q&A)
 * - API Request Contract Schemas (Architecture Generation, Component Explanation, Q&A)
 * - Validation Error Mapping (ZodError -> ApiErrorResponse with INVALID_INPUT)
 */

// Requirements Schemas
export * from './requirements'

// Citation Schemas
export * from './citation'

// Architecture Schemas
export * from './architecture'

// Q&A Schemas
export * from './qa'

// API Request Contract Schemas
export * from './contracts'

// Semantic Retrieval Schemas
export * from './retrieval'

// Evaluation Schemas
export * from './evaluation'

// Error Mapping & Validation Helpers
export * from './error'

