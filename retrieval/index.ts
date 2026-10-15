/**
 * Arca Semantic Retrieval Module Boundary (Phase 5)
 *
 * Public export boundary for Phase 5 semantic retrieval:
 * - Domain contracts and result types
 * - Vector search providers (Cloudflare Vectorize & mock)
 * - D1 chunk hydrators (Cloudflare D1 & mock)
 * - Context assembly, diversity, and budgeting utilities
 * - SemanticRetriever orchestrator
 */

export * from './types.ts'
export * from './vector-search.ts'
export * from './hydration.ts'
export * from './context.ts'
export * from './retriever.ts'
