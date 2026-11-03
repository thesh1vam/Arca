/**
 * Arca API Observability & Structured Logging (Phase 11.2)
 *
 * Lightweight, privacy-safe structured JSON logging, request correlation,
 * and Server-Timing header generation for Arca edge API routes.
 */

import type { GenerationUsage } from '../../generation/types.ts'

export type EmbeddingCategory = 'query' | 'document'

export interface StructuredLogEvent {
  readonly timestamp: string
  readonly requestId: string
  readonly method: string
  readonly route: string
  readonly outcome: 'success' | 'client_error' | 'server_error'
  readonly statusCode: number
  readonly durationMs: number
  readonly timing?: Record<string, number>
  readonly usage?: GenerationUsage
  readonly estimatedEmbeddingTokens?: number
  readonly embeddingCategory?: EmbeddingCategory
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly dependency?: 'd1' | 'vectorize' | 'workers-ai' | 'runtime'
  }
}

export interface AnnotateOptions {
  readonly error?: {
    readonly code: string
    readonly message: string
    readonly dependency?: 'd1' | 'vectorize' | 'workers-ai' | 'runtime'
  }
  readonly timings?: Record<string, number>
  readonly usage?: GenerationUsage
  readonly estimatedEmbeddingTokens?: number
  readonly embeddingCategory?: EmbeddingCategory
}

export interface EmbeddingTelemetryOptions {
  readonly estimatedEmbeddingTokens: number
  readonly embeddingCategory: EmbeddingCategory
  readonly characterCount?: number
  readonly itemCount?: number
  readonly modelId?: string
  readonly requestId?: string
}

export interface EmbeddingLogEvent {
  readonly timestamp: string
  readonly type: 'embedding_telemetry'
  readonly estimatedEmbeddingTokens: number
  readonly embeddingCategory: EmbeddingCategory
  readonly characterCount?: number
  readonly itemCount?: number
  readonly modelId?: string
  readonly requestId?: string
}

export interface ResponseAnnotator {
  readonly requestId: string
  readonly startTime: number
  readonly route: string
  readonly annotate: (response: Response, options?: AnnotateOptions) => Response
}

// Configurable log sink for tests; defaults to console
let customLogSink: ((line: string) => void) | null = null

export function setLogSink(sink: ((line: string) => void) | null): void {
  customLogSink = sink
}

/**
 * Resolves request correlation ID:
 * 1. Validates untrusted incoming X-Request-Id (ASCII alphanumeric, hyphen, underscore, period; 1-64 chars).
 * 2. Falls back to trusted Cloudflare CF-Ray header if valid.
 * 3. Falls back to crypto.randomUUID().
 */
export function resolveRequestId(request: Request): string {
  const xRequestId = request.headers.get('x-request-id')
  if (xRequestId) {
    const trimmed = xRequestId.trim()
    if (trimmed.length >= 1 && trimmed.length <= 64 && /^[a-zA-Z0-9_.-]+$/.test(trimmed)) {
      return trimmed
    }
  }

  const cfRay = request.headers.get('cf-ray')
  if (cfRay) {
    const trimmed = cfRay.trim()
    if (trimmed.length >= 1 && trimmed.length <= 64 && /^[a-zA-Z0-9_.-]+$/.test(trimmed)) {
      return trimmed
    }
  }

  return crypto.randomUUID()
}

/**
 * Formats standard W3C Server-Timing header value.
 * Example: { total: 12.34, retrieval: 5.67 } -> "total;dur=12.3, retrieval;dur=5.7"
 */
export function formatServerTiming(timings: Record<string, number | undefined>): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(timings)) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
      const rounded = Math.round(value * 10) / 10
      parts.push(`${key};dur=${rounded}`)
    }
  }
  return parts.join(', ')
}

/**
 * Sanitizes error messages for structured logging:
 * - Strips raw HTML tags (e.g. Cloudflare 502/504 gateway error pages).
 * - Redacts bearer tokens and secrets.
 * - Redacts internal UUIDs (e.g. D1 database IDs).
 * - Truncates to bounded character length.
 */
export function sanitizeLogErrorMessage(message: string): string {
  if (!message) return ''
  return message
    .replace(/<[^>]*>/g, '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[REDACTED_UUID]')
    .trim()
    .slice(0, 300)
}

/**
 * Maps error characteristics to infrastructure dependency categories.
 */
export function classifyDependency(
  err: unknown
): 'd1' | 'vectorize' | 'workers-ai' | 'runtime' {
  if (!err) return 'runtime'
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase()
  if (message.includes('vectorize')) return 'vectorize'
  if (message.includes('d1') || message.includes('database')) return 'd1'
  if (
    message.includes('workers ai') ||
    message.includes('embedding') ||
    message.includes('inference') ||
    message.includes('model')
  ) {
    return 'workers-ai'
  }
  return 'runtime'
}

/**
 * Estimates token count for embedding inputs using the standard heuristic:
 * estimatedEmbeddingTokens ≈ Math.ceil(characterCount / 4)
 * Accepts either a single string or an array of strings.
 */
export function estimateEmbeddingTokens(input: string | readonly string[]): number {
  if (typeof input === 'string') {
    return Math.ceil(input.length / 4)
  }
  let totalChars = 0
  for (const text of input) {
    totalChars += text.length
  }
  return Math.ceil(totalChars / 4)
}

/**
 * Emits a structured log event for batch or background embedding operations
 * (e.g., ingestion pipeline document chunking).
 * Ensures no sensitive raw content, chunks, or queries are logged.
 */
export function logEmbeddingTelemetry(options: EmbeddingTelemetryOptions): void {
  try {
    const event: EmbeddingLogEvent = {
      timestamp: new Date().toISOString(),
      type: 'embedding_telemetry',
      estimatedEmbeddingTokens: options.estimatedEmbeddingTokens,
      embeddingCategory: options.embeddingCategory,
      characterCount: options.characterCount,
      itemCount: options.itemCount,
      modelId: options.modelId,
      requestId: options.requestId,
    }
    const serialized = JSON.stringify(event)
    if (customLogSink) {
      customLogSink(serialized)
      return
    }
    console.info(serialized)
  } catch {
    // Fail-safe: Logging failure must never fail an operation
  }
}

/**
 * Emits a structured log event as a single-line JSON string.
 * Guaranteed never to throw or disrupt request handling.
 */
export function emitStructuredLog(event: StructuredLogEvent): void {
  try {
    const serialized = JSON.stringify(event)
    if (customLogSink) {
      customLogSink(serialized)
      return
    }
    if (event.outcome === 'server_error') {
      console.error(serialized)
    } else {
      console.info(serialized)
    }
  } catch {
    // Fail-safe: Logging failure must never fail an API request
  }
}

/**
 * Creates a response annotator for an inbound API request.
 * Measures total duration with performance.now(), injects X-Request-Id and
 * Server-Timing headers into the returned response, and emits exactly one
 * structured completion log event.
 */
export function createResponseAnnotator(
  request: Request,
  route: string
): ResponseAnnotator {
  const startTime = performance.now()
  const requestId = resolveRequestId(request)

  return {
    requestId,
    startTime,
    route,
    annotate(response: Response, options?: AnnotateOptions): Response {
      const durationMs = Math.round((performance.now() - startTime) * 10) / 10
      const outcome: StructuredLogEvent['outcome'] =
        response.status < 400
          ? 'success'
          : response.status < 500
          ? 'client_error'
          : 'server_error'

      const serverTiming = formatServerTiming({
        total: durationMs,
        ...options?.timings,
      })

      // Attempt to modify headers in-place or rebuild response if headers are immutable
      let finalResponse: Response
      try {
        response.headers.set('X-Request-Id', requestId)
        response.headers.set('X-Content-Type-Options', 'nosniff')
        response.headers.set('X-Frame-Options', 'DENY')
        if (serverTiming) {
          response.headers.set('Server-Timing', serverTiming)
        }
        finalResponse = response
      } catch {
        const headers = new Headers(response.headers)
        headers.set('X-Request-Id', requestId)
        headers.set('X-Content-Type-Options', 'nosniff')
        headers.set('X-Frame-Options', 'DENY')
        if (serverTiming) {
          headers.set('Server-Timing', serverTiming)
        }
        finalResponse = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        })
      }

      const safeUsage = options?.usage
        ? {
            model: typeof options.usage.model === 'string' ? options.usage.model : undefined,
            promptTokens:
              typeof options.usage.promptTokens === 'number'
                ? options.usage.promptTokens
                : undefined,
            completionTokens:
              typeof options.usage.completionTokens === 'number'
                ? options.usage.completionTokens
                : undefined,
            totalTokens:
              typeof options.usage.totalTokens === 'number'
                ? options.usage.totalTokens
                : undefined,
          }
        : undefined

      const safeEstimatedEmbeddingTokens =
        typeof options?.estimatedEmbeddingTokens === 'number' &&
        Number.isFinite(options.estimatedEmbeddingTokens)
          ? options.estimatedEmbeddingTokens
          : undefined

      emitStructuredLog({
        timestamp: new Date().toISOString(),
        requestId,
        method: request.method,
        route,
        outcome,
        statusCode: response.status,
        durationMs,
        timing: options?.timings,
        usage:
          safeUsage &&
          (safeUsage.model !== undefined ||
            safeUsage.promptTokens !== undefined ||
            safeUsage.completionTokens !== undefined ||
            safeUsage.totalTokens !== undefined)
            ? safeUsage
            : undefined,
        estimatedEmbeddingTokens: safeEstimatedEmbeddingTokens,
        embeddingCategory: safeEstimatedEmbeddingTokens !== undefined ? options?.embeddingCategory : undefined,
        error: options?.error
          ? {
              code: options.error.code,
              message: sanitizeLogErrorMessage(options.error.message),
              dependency: options.error.dependency,
            }
          : undefined,
      })

      return finalResponse
    },
  }
}
