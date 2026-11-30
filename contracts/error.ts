/**
 * Canonical API Error Contract (Phase 2.4)
 *
 * Defines uniform, sanitized error structures across all Arca API boundaries.
 * Prevents leakage of internal stack traces, database details, or provider errors.
 */

/**
 * Standardized API error classification codes.
 */
export type ApiErrorCode =
  /** Malformed request payload, invalid parameters, or domain validation failure (HTTP 400) */
  | 'INVALID_INPUT'
  /** Authentication required or session token invalid/expired (HTTP 401) */
  | 'UNAUTHORIZED'
  /** Authentication infrastructure failure (HTTP 503) */
  | 'AUTH_INFRASTRUCTURE_ERROR'
  /** Specified resource or component identifier was not found in context (HTTP 404) */
  | 'RESOURCE_NOT_FOUND'
  /** Request quota or rate threshold exceeded on application rate limiter (HTTP 429) */
  | 'RATE_LIMITED'
  /** Temporary upstream Workers AI rate limit or throttling exceeded (HTTP 429) */
  | 'UPSTREAM_RATE_LIMITED'
  /** Account-level daily Workers AI quota exhausted; resets at 00:00 UTC (HTTP 429) */
  | 'QUOTA_EXHAUSTED'
  /** Upstream model inference, vector search, or edge worker temporarily unavailable (HTTP 503) */
  | 'SERVICE_UNAVAILABLE'
  /** Unexpected internal server execution error (HTTP 500) */
  | 'INTERNAL_ERROR'
  /** Request cancelled by client (HTTP 499) */
  | 'REQUEST_ABORTED'

/**
 * Field-level validation or parameter error detail.
 */
export interface ApiErrorDetail {
  /** Property path or parameter name associated with the failure */
  readonly field?: string
  /** Human-readable explanation of the validation constraint violation */
  readonly message: string
  /** Granular error identifier */
  readonly code?: string
}

/**
 * Canonical API Error response body returned on non-2xx HTTP responses.
 */
export interface ApiErrorResponse {
  readonly error: {
    /** High-level error classification code */
    readonly code: ApiErrorCode
    /** Sanitized, user-facing error message */
    readonly message: string
    /** Corresponding HTTP status code */
    readonly statusCode: number
    /** Optional field-level error details (for INVALID_INPUT) */
    readonly details?: readonly ApiErrorDetail[]
    /** Optional cooldown recommendation in seconds (for RATE_LIMITED, UPSTREAM_RATE_LIMITED, or QUOTA_EXHAUSTED) */
    readonly retryAfterSeconds?: number
    /** Optional Unix epoch timestamp in seconds when the quota or window resets */
    readonly resetEpochSeconds?: number
  }
}

/**
 * Generic result envelope discriminating successful data from API errors.
 */
export type ApiResponse<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly error: ApiErrorResponse['error'] }
