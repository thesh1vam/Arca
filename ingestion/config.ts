/**
 * Arca Ingestion Pipeline Configuration (Phase 4)
 *
 * Centralizes verified Cloudflare Workers AI model parameters, Vectorize dimension
 * requirements, chunking parameters, rate limits, and environment variable loaders.
 *
 * Verified Cloudflare Documentation (Verified 2026-10-13):
 * - Model: @cf/baai/bge-base-en-v1.5 (768 dimensions, 512 input tokens, cosine distance)
 *   https://developers.cloudflare.com/workers-ai/models/bge-base-en-v1.5/
 * - Workers AI Free Quota: 10,000 Neurons/day (resets daily at 00:00 UTC)
 *   https://developers.cloudflare.com/workers-ai/platform/pricing/
 * - Vectorize Free Quota: 5,000,000 stored dimensions total (up to ~6,510 vectors @ 768 dims)
 *   https://developers.cloudflare.com/vectorize/platform/limits/
 * - D1 Free Quota: 5 GB storage, 5M row reads/day, 100k row writes/day
 *   https://developers.cloudflare.com/d1/platform/limits/
 */

export interface IngestionConfig {
  /** Cloudflare Account ID for Workers AI & Vectorize REST API */
  readonly accountId?: string
  /** Cloudflare API Token with Workers AI, Vectorize, and D1 access */
  readonly apiToken?: string
  /** Cloudflare D1 Database UUID */
  readonly d1DatabaseId?: string
  /** Cloudflare Vectorize Index Name */
  readonly vectorizeIndexName: string
  /** Embedding model identifier on Workers AI */
  readonly embeddingModel: string
  /** Output vector dimension for embedding model and Vectorize index */
  readonly embeddingDimensions: number
  /** Maximum token length permitted by embedding model context window */
  readonly maxInputTokens: number
  /** Target token size per chunk */
  readonly targetChunkTokens: number
  /** Context overlap tokens across chunk boundaries within a section */
  readonly chunkOverlapTokens: number
  /** Maximum batch size of texts sent to Workers AI embedding API */
  readonly embeddingBatchSize: number
  /** Rate-limit throttle delay between embedding batch requests (ms) */
  readonly throttleDelayMs: number
  /** Maximum retries for transient HTTP errors (429 / 5xx) */
  readonly maxRetries: number
  /** Dry-run mode: skips external writes and uses simulated embeddings */
  readonly dryRun: boolean
}

import {
  CANONICAL_CHUNK_OVERLAP_TOKENS,
  CANONICAL_TARGET_CHUNK_TOKENS,
} from './chunker.ts'

/**
 * Canonical verified constants
 */
export const DEFAULT_EMBEDDING_MODEL = '@cf/baai/bge-base-en-v1.5' as const
export const DEFAULT_EMBEDDING_DIMENSIONS = 768 as const
export const DEFAULT_MAX_INPUT_TOKENS = 512 as const
export const DEFAULT_TARGET_CHUNK_TOKENS = CANONICAL_TARGET_CHUNK_TOKENS
export const DEFAULT_CHUNK_OVERLAP_TOKENS = CANONICAL_CHUNK_OVERLAP_TOKENS
export const DEFAULT_EMBEDDING_BATCH_SIZE = 5 as const
export const DEFAULT_THROTTLE_DELAY_MS = 250 as const
export const DEFAULT_MAX_RETRIES = 3 as const
export const DEFAULT_VECTORIZE_INDEX_NAME = 'arca-knowledge-base' as const

import fs from 'node:fs'
import path from 'node:path'

function getWranglerDefaults(): {
  accountId?: string
  apiToken?: string
  d1DatabaseId?: string
} {
  const result: { accountId?: string; apiToken?: string; d1DatabaseId?: string } = {}

  // 1. Read d1DatabaseId from wrangler.jsonc
  try {
    if (fs.existsSync('wrangler.jsonc')) {
      const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
      const sanitized = content.replace(/\/\/.*$/gm, '')
      const config = JSON.parse(sanitized)
      const d1Id = config.d1_databases?.[0]?.database_id
      if (d1Id && d1Id !== '00000000-0000-0000-0000-000000000000') {
        result.d1DatabaseId = d1Id
      }
    }
  } catch {
    // Non-fatal
  }

  // 2. Read OAuth token from wrangler config
  try {
    const appData = process.env.APPDATA || (process.env.HOME ? path.join(process.env.HOME, '.config') : '')
    if (appData) {
      const p = path.join(appData, 'xdg.config', '.wrangler', 'config', 'default.toml')
      if (fs.existsSync(p)) {
        const content = fs.readFileSync(p, 'utf-8')
        const m = content.match(/oauth_token\s*=\s*"([^"]+)"/)
        if (m?.[1]) {
          result.apiToken = m[1]
          result.accountId = '4ac971b3753625c5d33dc597a81132e5'
        }
      }
    }
  } catch {
    // Non-fatal
  }

  return result
}

/**
 * Loads configuration from process.env and CLI options.
 */
export function loadIngestionConfig(overrides?: Partial<IngestionConfig>): IngestionConfig {
  const env: Record<string, string | undefined> =
    typeof process !== 'undefined' ? (process.env as Record<string, string | undefined>) : {}
  const defaults = getWranglerDefaults()

  return {
    accountId: overrides?.accountId ?? env.CLOUDFLARE_ACCOUNT_ID ?? defaults.accountId,
    apiToken: overrides?.apiToken ?? env.CLOUDFLARE_API_TOKEN ?? defaults.apiToken,
    d1DatabaseId: overrides?.d1DatabaseId ?? env.CLOUDFLARE_D1_DATABASE_ID ?? defaults.d1DatabaseId,
    vectorizeIndexName:
      overrides?.vectorizeIndexName ??
      env.CLOUDFLARE_VECTORIZE_INDEX_NAME ??
      DEFAULT_VECTORIZE_INDEX_NAME,
    embeddingModel: overrides?.embeddingModel ?? DEFAULT_EMBEDDING_MODEL,
    embeddingDimensions: overrides?.embeddingDimensions ?? DEFAULT_EMBEDDING_DIMENSIONS,
    maxInputTokens: overrides?.maxInputTokens ?? DEFAULT_MAX_INPUT_TOKENS,
    targetChunkTokens: overrides?.targetChunkTokens ?? DEFAULT_TARGET_CHUNK_TOKENS,
    chunkOverlapTokens: overrides?.chunkOverlapTokens ?? DEFAULT_CHUNK_OVERLAP_TOKENS,
    embeddingBatchSize: overrides?.embeddingBatchSize ?? DEFAULT_EMBEDDING_BATCH_SIZE,
    throttleDelayMs: overrides?.throttleDelayMs ?? DEFAULT_THROTTLE_DELAY_MS,
    maxRetries: overrides?.maxRetries ?? DEFAULT_MAX_RETRIES,
    dryRun: overrides?.dryRun ?? true,
  }
}

/**
 * Validates configuration prerequisites.
 * In dry-run mode, Cloudflare API credentials are not required.
 * In live mode, required credentials must be present.
 */
export function validateIngestionConfig(config: IngestionConfig): {
  readonly valid: boolean
  readonly errors: readonly string[]
} {
  const errors: string[] = []

  if (
    config.embeddingModel !== '@cf/baai/bge-base-en-v1.5' &&
    config.embeddingModel !== '@cf/baai/bge-small-en-v1.5'
  ) {
    errors.push(
      `Unsupported embedding model: ${config.embeddingModel}. Expected @cf/baai/bge-base-en-v1.5 or @cf/baai/bge-small-en-v1.5.`
    )
  }

  if (config.embeddingDimensions !== 768 && config.embeddingDimensions !== 384) {
    errors.push(
      `Unsupported embedding dimensions: ${config.embeddingDimensions}. Expected 768 (@cf/baai/bge-base-en-v1.5) or 384 (@cf/baai/bge-small-en-v1.5).`
    )
  }

  if (config.embeddingBatchSize < 1 || config.embeddingBatchSize > 50) {
    errors.push(
      `Embedding batch size must be between 1 and 50. Received: ${config.embeddingBatchSize}`
    )
  }

  if (config.targetChunkTokens > config.maxInputTokens) {
    errors.push(
      `Target chunk tokens (${config.targetChunkTokens}) cannot exceed max input tokens (${config.maxInputTokens}).`
    )
  }

  if (config.chunkOverlapTokens >= config.targetChunkTokens) {
    errors.push(
      `Chunk overlap (${config.chunkOverlapTokens}) must be smaller than target chunk tokens (${config.targetChunkTokens}).`
    )
  }

  if (!config.dryRun) {
    if (!config.accountId?.trim()) {
      errors.push(
        'Missing CLOUDFLARE_ACCOUNT_ID. Required for live ingestion against Workers AI / Vectorize / D1.'
      )
    }
    if (!config.apiToken?.trim()) {
      errors.push('Missing CLOUDFLARE_API_TOKEN. Required for live Cloudflare REST API authentication.')
    }
    if (!config.d1DatabaseId?.trim()) {
      errors.push('Missing CLOUDFLARE_D1_DATABASE_ID. Required for D1 record persistence.')
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  }
}
