import { createIdleRequest, type RequestState } from './request'

/**
 * Architecture-Aware Q&A State Boundary.
 *
 * Dedicated state boundary for Q&A interaction over generated architectures.
 * Separates:
 * - Current question / input draft
 * - Message history (conversation thread)
 * - Async query lifecycle / request status
 *
 * NOTE: Independent of RAG, Workers AI, Vectorize, or embedding pipelines.
 */

export type QaRole = 'user' | 'assistant' | 'system'

export interface QaMessage {
  readonly id: string
  readonly role: QaRole
  readonly content: string
  readonly createdAt: number
}

export interface QaState {
  readonly currentQuestion: string
  readonly messages: readonly QaMessage[]
  readonly request: RequestState
}

export const initialQaState: QaState = {
  currentQuestion: '',
  messages: [],
  request: createIdleRequest(),
}
