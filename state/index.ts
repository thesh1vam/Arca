/**
 * Arca Application State Architecture (Phase 2.2)
 *
 * Establishes explicit, isolated boundaries for:
 * 1. UI State (presentation, navigation, transient input)
 * 2. Request State (reusable async lifecycle: idle, pending, success, error)
 * 3. Requirements State (structured requirements placeholder & request boundary)
 * 4. Architecture State (architecture presence, lifecycle, data boundary)
 * 5. Selected Component State (component selection by identity/reference only)
 * 6. Q&A State (questions, conversation messages, request lifecycle)
 */

// Request State
export * from './request'

// UI State
export * from './ui'

// Requirements State
export * from './requirements'

// Architecture State
export * from './architecture'

// Selected Component State
export * from './selection'

// Q&A State
export * from './qa'

// State Providers and Hooks
export * from './provider'
