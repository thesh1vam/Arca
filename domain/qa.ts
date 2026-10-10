/**
 * Canonical Q&A Domain Model (Phase 2.3)
 *
 * Defines the minimal message and question structures required by the
 * architecture-aware Q&A interaction model.
 */

export type QaRole = 'user' | 'assistant' | 'system'

/**
 * An individual message within an architectural Q&A conversation.
 */
export interface QaMessage {
  /** Stable unique message identifier */
  readonly id: string
  /** Message author role */
  readonly role: QaRole
  /** Text content of the question or answer */
  readonly content: string
  /** Timestamp when the message was recorded */
  readonly createdAt: number
  /** Optional citation identifiers grounding the answer */
  readonly citationIds?: readonly string[]
  /** Optional component identifiers discussed in the answer */
  readonly referencedComponentIds?: readonly string[]
}
