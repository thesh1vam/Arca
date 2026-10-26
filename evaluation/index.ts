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
export * from './augmented-dataset.ts'
export * from './corpus.ts'
export * from './harness.ts'
export * from './live-runner.ts'
export * from './lexical.ts'
export * from './hybrid.ts'
export * from './strategy-comparison.ts'
export * from './generation-rubric.ts'
export * from './generation-harness.ts'
export * from './scoping.ts'



