import type { QaMessage, QaRole } from '@/domain'
import { createIdleRequest, type RequestState } from './request'

/**
 * Architecture-Aware Q&A State Boundary.
 *
 * Dedicated state boundary for Q&A interaction over generated architectures.
 * Re-exports canonical Q&A domain models (QaRole, QaMessage) and manages
 * conversational draft input and async query lifecycle.
 */

export type { QaMessage, QaRole }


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
