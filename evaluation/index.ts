/**
 * Arca Evaluation Public API Boundary (Phase 10.1)
 *
 * Single export entry point for RAG evaluation:
 * - Evaluation types and contracts
 * - Verified evaluation dataset and chunk registry
 * - Metric calculation functions (Hit@K, MRR, percentiles)
 * - Deterministic corpus fixture
 * - Evaluation benchmark harness
 */

export * from './types.ts'
export * from './metrics.ts'
export * from './dataset.ts'
export * from './corpus.ts'
export * from './harness.ts'
