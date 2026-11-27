/**
 * Arca Vector Search Providers (Phase 5)
 *
 * Implements Cloudflare Vectorize nearest-neighbor top-K search:
 * - Live Cloudflare REST API vector search provider
 * - Deterministic in-memory mock provider for offline tests and local development
 */

import { VectorSearchError } from './types.ts'
import type {
  VectorSearchMatch,
  VectorSearchOptions,
  VectorSearchProvider,
} from './types.ts'

export interface VectorizeIndexBinding {
  query(
    vector: readonly number[],
    options?: {
      readonly topK?: number
      readonly returnValues?: boolean
      readonly returnMetadata?: 'all' | 'indexed' | 'none'
      readonly filter?: Record<string, unknown>
    }
  ): Promise<{
    readonly count: number
    readonly matches: readonly {
      readonly id: string
      readonly score: number
      readonly metadata?: Record<string, string | number | boolean>
    }[]
  }>
}

export type CloudflareVectorSearchConfig =
  | {
      readonly binding: VectorizeIndexBinding
    }
  | {
      readonly accountId: string
      readonly apiToken: string
      readonly vectorizeIndexName: string
    }

/**
 * Cloudflare Vectorize Search Provider.
 * Supports both native Cloudflare Worker bindings (env.VECTORIZE) and REST API credentials.
 */
export class CloudflareVectorSearchProvider implements VectorSearchProvider {
  private readonly config: CloudflareVectorSearchConfig

  constructor(config: CloudflareVectorSearchConfig) {
    if ('binding' in config) {
      if (!config.binding) {
        throw new VectorSearchError('Invalid Cloudflare Vectorize binding provided.')
      }
      this.config = config
    } else {
      if (!config.accountId || !config.apiToken || !config.vectorizeIndexName) {
        throw new VectorSearchError(
          'Missing required Cloudflare Vectorize credentials (accountId, apiToken, vectorizeIndexName).'
        )
      }
      this.config = config
    }
  }

  async search(
    vector: readonly number[],
    options?: VectorSearchOptions
  ): Promise<readonly VectorSearchMatch[]> {
    const topK = Math.max(1, Math.min(options?.topK ?? 5, 100))

    // Cloudflare Vectorize metadata filter structure
    const filter: Record<string, string> = {}
    if (options?.filterSourceId) {
      filter.sourceId = options.filterSourceId
    }
    if (options?.filterDocumentId) {
      filter.documentId = options.filterDocumentId
    }

    // Path 1: Native Cloudflare Worker Binding (preferred in production edge worker)
    if ('binding' in this.config) {
      try {
        const res = await this.config.binding.query(vector, {
          topK,
          returnValues: false,
          returnMetadata: 'all',
          filter: Object.keys(filter).length > 0 ? filter : undefined,
        })
        if (!res || !Array.isArray(res.matches)) {
          throw new VectorSearchError(
            'Vectorize binding returned a malformed response: missing matches array.'
          )
        }
        return res.matches.map((m) => ({
          id: m.id,
          score: typeof m.score === 'number' ? m.score : 0,
          metadata: m.metadata,
        }))
      } catch (err) {
        if (err instanceof VectorSearchError) throw err
        throw new VectorSearchError(
          `Vectorize binding query failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    // Path 2: Cloudflare REST API (used in Node CLI / external scripts)
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/vectorize/v2/indexes/${this.config.vectorizeIndexName}/query`

    const requestBody: {
      vector: readonly number[]
      topK: number
      returnValues: boolean
      returnMetadata: string
      filter?: Record<string, string>
    } = {
      vector,
      topK,
      returnValues: false,
      returnMetadata: 'all',
    }

    if (Object.keys(filter).length > 0) {
      requestBody.filter = filter
    }

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new VectorSearchError('Vectorize query timed out after 10000ms.')
      }
      throw new VectorSearchError(
        `Network error during Vectorize query: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      const sanitized = errorText.startsWith('<') ? '' : `: ${errorText.slice(0, 200)}`
      throw new VectorSearchError(
        `Vectorize query failed (HTTP ${response.status})${sanitized}`
      )
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (err) {
      throw new VectorSearchError(
        `Malformed JSON response from Vectorize: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const typedData = data as {
      readonly success?: boolean
      readonly errors?: readonly { readonly message: string }[]
      readonly result?: {
        readonly matches?: readonly {
          readonly id: string
          readonly score: number
          readonly metadata?: Record<string, string | number | boolean>
        }[]
      }
    }

    if (typedData.success === false) {
      const errMsg =
        typedData.errors?.map((e) => e.message).join('; ') || 'Unknown Vectorize error'
      throw new VectorSearchError(`Vectorize query error: ${errMsg}`)
    }

    const matches = typedData.result?.matches
    if (!Array.isArray(matches)) {
      throw new VectorSearchError(
        'Malformed Vectorize response: missing result.matches array.'
      )
    }

    return matches.map((m) => ({
      id: m.id,
      score: typeof m.score === 'number' ? m.score : 0,
      metadata: m.metadata,
    }))
  }
}

/**
 * Deterministic Mock Vector Search Provider for automated testing and offline development.
 */
export class MockVectorSearchProvider implements VectorSearchProvider {
  private readonly records: {
    readonly id: string
    readonly vector: readonly number[]
    readonly metadata?: Record<string, string | number | boolean>
  }[] = []

  /**
   * Registers a vector record into the mock index.
   */
  registerRecord(
    id: string,
    vector: readonly number[],
    metadata?: Record<string, string | number | boolean>
  ): void {
    this.records.push({ id, vector, metadata })
  }

  /**
   * Clears all registered records in the mock index.
   */
  clear(): void {
    this.records.length = 0
  }

  async search(
    vector: readonly number[],
    options?: VectorSearchOptions
  ): Promise<readonly VectorSearchMatch[]> {
    const topK = Math.max(1, Math.min(options?.topK ?? 5, 100))

    let candidates = this.records

    if (options?.filterSourceId) {
      candidates = candidates.filter(
        (c) => c.metadata?.sourceId === options.filterSourceId
      )
    }
    if (options?.filterDocumentId) {
      candidates = candidates.filter(
        (c) => c.metadata?.documentId === options.filterDocumentId
      )
    }

    const scored = candidates.map((candidate) => {
      const score = computeCosineSimilarity(vector, candidate.vector)
      return {
        id: candidate.id,
        score,
        metadata: candidate.metadata,
      }
    })

    // Sort descending by similarity score
    scored.sort((a, b) => b.score - a.score)

    return scored.slice(0, topK)
  }
}

/**
 * Computes cosine similarity between two normalized or arbitrary vectors.
 */
function computeCosineSimilarity(
  a: readonly number[],
  b: readonly number[]
): number {
  if (a.length !== b.length || a.length === 0) return 0

  let dotProduct = 0
  let normA = 0
  let normB = 0

  for (let i = 0; i < a.length; i++) {
    const valA = a[i] ?? 0
    const valB = b[i] ?? 0
    dotProduct += valA * valB
    normA += valA * valA
    normB += valB * valB
  }

  if (normA === 0 || normB === 0) return 0
  const similarity = dotProduct / (Math.sqrt(normA) * Math.sqrt(normB))
  return Math.max(0, Math.min(similarity, 1))
}
