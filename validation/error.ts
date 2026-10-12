/**
 * Validation Error Mapping Utilities (Phase 2.5)
 *
 * Maps runtime Zod validation failures into the canonical ApiErrorResponse shape
 * with INVALID_INPUT (HTTP 400) and safe, sanitized field-level error details.
 * Prevents leakage of internal stack traces, system errors, or implementation details.
 */

import { z } from 'zod'
import type { ApiErrorDetail, ApiErrorResponse } from '@/contracts'

/**
 * Type guard to check if an unknown error is a ZodError.
 * Prevents misclassifying unexpected programming or system errors as validation failures.
 */
export function isZodError(error: unknown): error is z.ZodError {
  return error instanceof z.ZodError
}

/**
 * Transforms a ZodError into the canonical ApiErrorResponse structure.
 *
 * @param error - The ZodError thrown or produced during schema parsing
 * @param customMessage - Optional overarching error message (defaults to 'Invalid request payload')
 * @returns Sanitized ApiErrorResponse with field-level details
 */
export function zodErrorToApiErrorResponse(
  error: z.ZodError,
  customMessage = 'Invalid request payload'
): ApiErrorResponse {
  const details: ApiErrorDetail[] = error.issues.map((issue) => ({
    field:
      issue.path.length > 0
        ? issue.path.map((segment) => String(segment)).join('.')
        : undefined,
    message: issue.message,
    code: issue.code,
  }))

  return {
    error: {
      code: 'INVALID_INPUT',
      message: customMessage,
      statusCode: 400,
      details,
    },
  }
}

/**
 * Validation result discriminated union.
 */
export type ValidationResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly errorResponse: ApiErrorResponse }

/**
 * Reusable helper to safely validate unknown data against a Zod schema.
 * Returns typed data on success, or canonical ApiErrorResponse on validation failure.
 *
 * @param schema - The Zod schema to validate against
 * @param data - The untrusted input data to validate
 * @param customErrorMessage - Optional customized error message on failure
 */
export function validatePayload<T>(
  schema: z.ZodType<T>,
  data: unknown,
  customErrorMessage?: string
): ValidationResult<T> {
  const result = schema.safeParse(data)
  if (result.success) {
    return {
      success: true,
      data: result.data,
    }
  }

  return {
    success: false,
    errorResponse: zodErrorToApiErrorResponse(result.error, customErrorMessage),
  }
}
