/**
 * Arca Shared Telemetry & Embedding Observability (Phase 11.5)
 *
 * Neutral shared module for embedding token estimation and telemetry logging.
 * Decoupled from the HTTP API presentation layer to prevent architectural inversion
 * from offline ingestion / domain subsystems into the API layer.
 */

export type EmbeddingCategory = 'query' | 'document'

export interface EmbeddingTelemetry {
  readonly estimatedEmbeddingTokens: number
  readonly embeddingCategory: EmbeddingCategory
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

let customTelemetryLogSink: ((line: string) => void) | null = null

export function setTelemetryLogSink(sink: ((line: string) => void) | null): void {
  customTelemetryLogSink = sink
}

export function getTelemetryLogSink(): ((line: string) => void) | null {
  return customTelemetryLogSink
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
    if (customTelemetryLogSink) {
      customTelemetryLogSink(serialized)
      return
    }
    console.info(serialized)
  } catch {
    // Fail-safe: Logging failure must never fail an operation
  }
}
