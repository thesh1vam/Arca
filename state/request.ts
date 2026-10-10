/**
 * Reusable conceptual and implementation boundary for asynchronous operation state.
 *
 * Designed to represent the execution lifecycle of asynchronous tasks
 * (e.g. requirements extraction, architecture generation, citations retrieval, Q&A)
 * independently of any network transport, Cloudflare bindings, or backend APIs.
 */

export type RequestStatus = 'idle' | 'pending' | 'success' | 'error'

export interface RequestState<E = string> {
  readonly status: RequestStatus
  readonly error: E | null
  readonly startedAt: number | null
  readonly finishedAt: number | null
}

export function createIdleRequest<E = string>(): RequestState<E> {
  return {
    status: 'idle',
    error: null,
    startedAt: null,
    finishedAt: null,
  }
}

export function createPendingRequest<E = string>(): RequestState<E> {
  return {
    status: 'pending',
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  }
}

export function createSuccessRequest<E = string>(startedAt?: number | null): RequestState<E> {
  return {
    status: 'success',
    error: null,
    startedAt: startedAt ?? null,
    finishedAt: Date.now(),
  }
}

export function createErrorRequest<E = string>(
  error: E,
  startedAt?: number | null
): RequestState<E> {
  return {
    status: 'error',
    error,
    startedAt: startedAt ?? null,
    finishedAt: Date.now(),
  }
}

export function isIdle<E>(state: RequestState<E>): boolean {
  return state.status === 'idle'
}

export function isPending<E>(state: RequestState<E>): boolean {
  return state.status === 'pending'
}

export function isSuccess<E>(state: RequestState<E>): boolean {
  return state.status === 'success'
}

export function isError<E>(state: RequestState<E>): boolean {
  return state.status === 'error'
}
