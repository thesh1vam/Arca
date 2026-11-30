/**
 * Defensive Frontend API Response Utilities (Phase 11.1 Pass 3)
 *
 * Provides resilient, typed response parsing and error extraction across Arca:
 * - Safely handles non-JSON, empty, and malformed response bodies without throwing SyntaxErrors.
 * - Extracts canonical error envelopes while providing secure fallbacks for edge gateway errors (502/504),
 *   rate limits (429), payload size rejections (413), and service outages (503).
 * - Prevents leakage of internal stack traces, database identifiers, and raw gateway HTML to end users.
 * - Distinguishes deliberate request aborts/cancellations from actionable network failures.
 */

import type { ApiErrorCode, ApiResponse } from '../contracts/error.ts'

export function isAbortError(error: unknown): boolean {
  if (!error) return false
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true
  }
  return false
}

export function getSafeErrorMessage(
  error: unknown,
  fallback = 'A network error occurred. Please retry.'
): string {
  if (isAbortError(error)) {
    return 'Request was cancelled.'
  }
  if (error instanceof TypeError && error.message.toLowerCase().includes('fetch')) {
    return 'Network connection error. Please verify your internet connection and retry.'
  }
  if (error instanceof Error && error.message && !error.message.includes('\n')) {
    if (error.name === 'SyntaxError') {
      return 'Received an invalid response from the server.'
    }
    return error.message
  }
  return fallback
}

export function getStatusFallback(
  statusCode: number,
  fallbackMessage?: string
): { code: ApiErrorCode; message: string } {
  switch (statusCode) {
    case 400:
      return {
        code: 'INVALID_INPUT',
        message: fallbackMessage || 'Invalid request. Please check your input and try again.',
      }
    case 401:
      return {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in with Google.',
      }
    case 404:
      return {
        code: 'RESOURCE_NOT_FOUND',
        message: fallbackMessage || 'The requested resource was not found.',
      }
    case 413:
      return {
        code: 'INVALID_INPUT',
        message: 'Request payload is too large. Please shorten your prompt or architecture.',
      }
    case 415:
      return {
        code: 'INVALID_INPUT',
        message: fallbackMessage || 'Unsupported media type. Please provide application/json.',
      }
    case 429:
      return {
        code: 'RATE_LIMITED',
        message: 'Rate limit exceeded. Please wait a moment before retrying.',
      }
    case 502:
    case 504:
      return {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Gateway error or service timeout. Please retry.',
      }
    case 503:
      return {
        code: 'SERVICE_UNAVAILABLE',
        message: 'AI service is temporarily unavailable. Please retry shortly.',
      }
    default:
      return {
        code: 'INTERNAL_ERROR',
        message: fallbackMessage || 'An unexpected server error occurred. Please retry.',
      }
  }
}

function extractHeaderRetryAfter(res: Response): number | undefined {
  const retryAfterHeader = typeof res.headers?.get === 'function' ? res.headers.get('retry-after') : null
  const parsedHeaderSeconds = retryAfterHeader ? Number(retryAfterHeader.trim()) : undefined
  return typeof parsedHeaderSeconds === 'number' && Number.isSafeInteger(parsedHeaderSeconds) && parsedHeaderSeconds > 0
    ? parsedHeaderSeconds
    : undefined
}

export async function parseApiResponse<T>(
  res: Response,
  fallbackMessage?: string
): Promise<ApiResponse<T>> {
  const validHeaderSeconds = extractHeaderRetryAfter(res)

  let rawText = ''
  try {
    rawText = await res.text()
  } catch (readErr) {
    if (isAbortError(readErr)) {
      throw readErr
    }
    const fallback = getStatusFallback(res.status, fallbackMessage)
    return {
      success: false,
      error: {
        code: fallback.code,
        message: fallback.message,
        statusCode: res.status || 500,
        retryAfterSeconds: validHeaderSeconds,
      },
    }
  }

  const trimmed = rawText.trim()

  if (!trimmed) {
    const fallback = getStatusFallback(res.status, fallbackMessage)
    return {
      success: false,
      error: {
        code: fallback.code,
        message: fallback.message,
        statusCode: res.status || 500,
        retryAfterSeconds: validHeaderSeconds,
      },
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // Non-JSON body (HTML gateway error, raw text, or malformed JSON)
    const fallback = getStatusFallback(res.status, fallbackMessage)
    return {
      success: false,
      error: {
        code: fallback.code,
        message: fallback.message,
        statusCode: res.status || 500,
        retryAfterSeconds: validHeaderSeconds,
      },
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    const fallback = getStatusFallback(res.status, fallbackMessage)
    return {
      success: false,
      error: {
        code: fallback.code,
        message: fallback.message,
        statusCode: res.status || 500,
        retryAfterSeconds: validHeaderSeconds,
      },
    }
  }

  const parsedObj = parsed as Record<string, unknown>

  // Canonical success envelope: { success: true, data: T }
  if (res.ok && parsedObj.success === true && 'data' in parsedObj && parsedObj.data !== undefined) {
    return {
      success: true,
      data: parsedObj.data as T,
    }
  }

  // Canonical error envelope: { success: false, error: { ... } } or { error: { ... } }
  const errorObj =
    parsedObj.error && typeof parsedObj.error === 'object' && !Array.isArray(parsedObj.error)
      ? (parsedObj.error as Record<string, unknown>)
      : null

  if (errorObj) {
    const code =
      typeof errorObj.code === 'string' && errorObj.code
        ? (errorObj.code as ApiErrorCode)
        : getStatusFallback(res.status, fallbackMessage).code

    const message =
      typeof errorObj.message === 'string' && errorObj.message.trim()
        ? errorObj.message.trim()
        : getStatusFallback(res.status, fallbackMessage).message

    const statusCode =
      typeof errorObj.statusCode === 'number' && Number.isFinite(errorObj.statusCode)
        ? errorObj.statusCode
        : res.status || 500

    return {
      success: false,
      error: {
        code,
        message,
        statusCode,
        details: Array.isArray(errorObj.details) ? errorObj.details : undefined,
        retryAfterSeconds:
          typeof errorObj.retryAfterSeconds === 'number'
            ? errorObj.retryAfterSeconds
            : validHeaderSeconds,
        resetEpochSeconds:
          typeof errorObj.resetEpochSeconds === 'number'
            ? errorObj.resetEpochSeconds
            : undefined,
      },
    }
  }

  // Arbitrary JSON that does not match expected envelope shape
  const fallback = getStatusFallback(res.status, fallbackMessage)

  return {
    success: false,
    error: {
      code: fallback.code,
      message: fallback.message,
      statusCode: res.status || 500,
      retryAfterSeconds: validHeaderSeconds,
    },
  }
}
