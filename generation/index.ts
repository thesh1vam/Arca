/**
 * Arca Architecture Generation Module Boundary (Phase 6)
 *
 * Public export boundary for Phase 6 architecture generation:
 * - Domain contracts, options, and typed error classes
 * - Grounded prompt construction
 * - Text generation providers (Workers AI & Mock)
 * - Defensive JSON parsing
 * - Cross-field semantic integrity & citation grounding verifiers
 * - ArchitectureGenerator orchestrator
 */

export * from './types.ts'
export * from './prompt.ts'
export * from './provider.ts'
export * from './parser.ts'
export * from './integrity.ts'
export * from './generator.ts'
export * from './explain-prompt.ts'
export * from './explainer.ts'
export * from './qa-prompt.ts'
export * from './qa.ts'
export * from './env.ts'


