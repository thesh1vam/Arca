/**
 * Arca Ingestion Embedding Client (Phase 4)
 *
 * Interfaces with Cloudflare Workers AI Text Embeddings REST API:
 * POST https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/run/@cf/baai/bge-base-en-v1.5
 *
 * Implements:
 * - Bounded batching (default 5 chunks/call)
 * - Exponential backoff with jitter on 429 (rate-limit) and transient 5xx errors
 * - Vector dimension validation (guarantees 768 dimensions)
 * - Mock embedding provider for offline dry-runs and automated unit tests
 */

import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
} from './config.ts'
import {
  GenerationProviderError,
  normalizeWorkersAiError,
} from '../generation/provider.ts'

export interface EmbeddingProvider {
  readonly modelId: string
  readonly dimensions: number
  readonly lastEstimatedTokens?: number
  generateEmbeddings(texts: readonly string[]): Promise<readonly number[][]>
}

export interface AiBinding {
  run(
    model: string,
    inputs: { text: string | readonly string[] }
  ): Promise<{ shape?: readonly number[]; data?: readonly (readonly number[])[] } | readonly (readonly number[])[]>
}

export type WorkersAIEmbeddingConfig =
  | {
      readonly binding: AiBinding
      readonly modelId?: string
      readonly dimensions?: number
      readonly batchSize?: number
      readonly throttleDelayMs?: number
      readonly maxRetries?: number
    }
  | {
      readonly accountId: string
      readonly apiToken: string
      readonly modelId?: string
      readonly dimensions?: number
      readonly batchSize?: number
      readonly throttleDelayMs?: number
      readonly maxRetries?: number
    }

/**
 * Cloudflare Workers AI Embedding Client.
 * Supports both native Cloudflare Worker bindings (env.AI) and REST API credentials.
 */
export class WorkersAIEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string
  readonly dimensions: number
  lastEstimatedTokens?: number
  private readonly binding?: AiBinding
  private readonly accountId: string
  private readonly apiToken: string
  private readonly batchSize: number
  private readonly throttleDelayMs: number
  private readonly maxRetries: number

  constructor(options: WorkersAIEmbeddingConfig) {
    this.binding = 'binding' in options ? options.binding : undefined
    this.accountId = 'accountId' in options ? options.accountId : ''
    this.apiToken = 'apiToken' in options ? options.apiToken : ''
    this.modelId = options.modelId ?? DEFAULT_EMBEDDING_MODEL
    this.dimensions = options.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS
    this.batchSize = options.batchSize ?? 5
    this.throttleDelayMs = options.throttleDelayMs ?? 250
    this.maxRetries = options.maxRetries ?? 3
  }

  async generateEmbeddings(texts: readonly string[]): Promise<readonly number[][]> {
    const totalChars = texts.reduce((sum, t) => sum + t.length, 0)
    this.lastEstimatedTokens = Math.ceil(totalChars / 4)
    if (texts.length === 0) return []

    const allVectors: number[][] = []

    // Process in bounded batches to respect Workers AI input limits
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize)
      const vectors = await this.embedBatchWithRetry(batch)
      allVectors.push(...vectors)

      // Throttle delay between batches to respect free neuron allowances
      if (i + this.batchSize < texts.length && this.throttleDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, this.throttleDelayMs))
      }
    }

    return allVectors
  }

  private async embedBatchWithRetry(batch: readonly string[]): Promise<number[][]> {
    if (this.binding) {
      let rawVectors: readonly (readonly number[])[] | undefined
      try {
        const data = await this.binding.run(this.modelId, { text: batch })
        if (Array.isArray(data)) {
          rawVectors = data
        } else if (data && typeof data === 'object' && 'data' in data && Array.isArray(data.data)) {
          rawVectors = data.data
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw err
        }
        const normalized = normalizeWorkersAiError(err)
        throw normalized
      }

      if (!rawVectors) {
        throw new Error('Unexpected response shape from Cloudflare Workers AI binding.')
      }

      if (rawVectors.length !== batch.length) {
        throw new Error(
          `Workers AI binding returned ${rawVectors.length} vectors for batch of ${batch.length} texts.`
        )
      }

      return rawVectors.map((vec, idx) => {
        if (vec.length !== this.dimensions) {
          throw new Error(
            `Workers AI vector at index ${idx} has ${vec.length} dimensions (expected ${this.dimensions}).`
          )
        }
        for (const val of vec) {
          if (!Number.isFinite(val)) {
            throw new Error(
              `Workers AI vector at index ${idx} contains invalid non-finite numerical component: ${val}`
            )
          }
        }
        return [...vec]
      })
    }

    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.modelId}`
    let attempt = 0
    let lastError: Error | null = null

    while (attempt <= this.maxRetries) {
      try {
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ text: batch }),
          signal: AbortSignal.timeout(15_000),
        })

        if (response.ok) {
          const data = (await response.json()) as {
            readonly result?: { readonly data?: number[][] } | number[][]
            readonly success?: boolean
            readonly errors?: readonly { readonly message: string }[]
          }

          let rawVectors: number[][] | undefined
          if (Array.isArray(data.result)) {
            rawVectors = data.result
          } else if (data.result && Array.isArray(data.result.data)) {
            rawVectors = data.result.data
          }

          if (!rawVectors) {
            throw new Error(
              `Unexpected Workers AI response shape: ${JSON.stringify(data).slice(0, 200)}`
            )
          }

          // Strict batch size validation
          if (rawVectors.length !== batch.length) {
            throw new Error(
              `Workers AI returned ${rawVectors.length} vectors for batch of ${batch.length} texts.`
            )
          }

          // Strict dimension and finite value validation
          for (let vIdx = 0; vIdx < rawVectors.length; vIdx++) {
            const vec = rawVectors[vIdx]
            if (!Array.isArray(vec) || vec.length !== this.dimensions) {
              throw new Error(
                `Workers AI returned vector with ${vec?.length ?? 0} dimensions; expected ${this.dimensions} for model "${this.modelId}".`
              )
            }
            for (let d = 0; d < vec.length; d++) {
              if (typeof vec[d] !== 'number' || !Number.isFinite(vec[d])) {
                throw new Error(
                  `Workers AI returned non-finite value at vector [${vIdx}][${d}].`
                )
              }
            }
          }

          return rawVectors
        }

        // Permanent client/auth/model errors (400, 401, 403, 404) are NOT retried
        if (
          response.status === 400 ||
          response.status === 401 ||
          response.status === 403 ||
          response.status === 404
        ) {
          const errorBody = await response.text()
          const permanentError = new Error(
            `Cloudflare Workers AI permanent error (HTTP ${response.status}): ${errorBody.slice(0, 200)}`
          )
          ;(permanentError as { isPermanent?: boolean }).isPermanent = true
          throw permanentError
        }

        // Rate-limit / neuron quota exhaustion (HTTP 429)
        if (response.status === 429) {
          const errorBody = await response.text()
          let parsedError: unknown = errorBody
          try {
            parsedError = JSON.parse(errorBody)
          } catch {
            // Keep raw errorBody text
          }

          const normalized = normalizeWorkersAiError(parsedError, 429, response.headers)

          // Daily quota exhaustion: must NOT retry or wait. Throw immediately!
          if (normalized.code === 'QUOTA_EXHAUSTED') {
            ;(normalized as { isPermanent?: boolean }).isPermanent = true
            throw normalized
          }

          // Temporary rate limit (UPSTREAM_RATE_LIMITED): preserve exponential retries
          attempt++
          if (attempt <= this.maxRetries) {
            const retryAfterHeader = response.headers.get('retry-after')
            let backoffMs: number
            if (retryAfterHeader && /^\d+$/.test(retryAfterHeader)) {
              backoffMs = Math.min(parseInt(retryAfterHeader, 10) * 1000, 10000)
            } else {
              backoffMs = Math.min(1000 * Math.pow(2, attempt) + Math.random() * 200, 10000)
            }
            await new Promise((res) => setTimeout(res, backoffMs))
            continue
          }

          ;(normalized as { isPermanent?: boolean }).isPermanent = true
          throw normalized
        }

        // Transient 5xx server errors: retry with backoff
        if (response.status >= 500 && response.status < 600) {
          attempt++
          if (attempt <= this.maxRetries) {
            const backoffMs = Math.min(1000 * Math.pow(2, attempt) + Math.random() * 200, 10000)
            await new Promise((res) => setTimeout(res, backoffMs))
            continue
          }

          const errorBody = await response.text()
          throw new Error(
            `HTTP ${response.status} after ${this.maxRetries} retries: ${errorBody.slice(0, 200)}`
          )
        }

        const errorBody = await response.text()
        throw new Error(
          `Cloudflare Workers AI request failed (HTTP ${response.status}): ${errorBody.slice(0, 200)}`
        )
      } catch (err) {
        if ((err as { isPermanent?: boolean })?.isPermanent) {
          throw err
        }
        if (err instanceof Error && err.name === 'AbortError') {
          throw err
        }
        if (err instanceof GenerationProviderError && err.code === 'QUOTA_EXHAUSTED') {
          throw err
        }
        lastError = err instanceof Error ? err : new Error(String(err))
        attempt++
        if (attempt <= this.maxRetries) {
          const backoffMs = 500 * Math.pow(2, attempt)
          await new Promise((res) => setTimeout(res, backoffMs))
        }
      }
    }

    throw lastError ?? new Error('Workers AI embedding failed after retries.')
  }
}

/**
 * Offline Mock Embedding Provider for tests and dry-runs.
 * Generates deterministic 768-dimension vectors without network requests.
 */
export class MockEmbeddingProvider implements EmbeddingProvider {
  readonly modelId: string
  readonly dimensions: number
  lastEstimatedTokens?: number

  constructor(options?: { readonly modelId?: string; readonly dimensions?: number }) {
    this.modelId = options?.modelId ?? DEFAULT_EMBEDDING_MODEL
    this.dimensions = options?.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS
  }

  async generateEmbeddings(texts: readonly string[]): Promise<readonly number[][]> {
    const totalChars = texts.reduce((sum, t) => sum + t.length, 0)
    this.lastEstimatedTokens = Math.ceil(totalChars / 4)
    return texts.map((text) => this.generateDeterministicVector(text))
  }

  private generateDeterministicVector(text: string): number[] {
    const vector = new Array<number>(this.dimensions).fill(0)
    let hash = 0
    for (let i = 0; i < text.length; i++) {
      hash = (hash << 5) - hash + text.charCodeAt(i)
      hash |= 0
    }

    for (let j = 0; j < this.dimensions; j++) {
      const pseudoVal = Math.sin(hash + j)
      vector[j] = Math.round(pseudoVal * 10000) / 10000
    }

    return vector
  }
}
