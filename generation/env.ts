/**
 * Arca Cloudflare Infrastructure & Environment Resolution (Phase 6 & 8)
 *
 * Centralizes resolution of Cloudflare Workers native bindings (AI, Vectorize, D1)
 * and server-side fallback credentials for local Node.js development.
 *
 * Guarantees:
 * - Edge bindings take precedence in Worker runtime and OpenNext preview environments.
 * - Credentials from process.env are merged for local Node.js execution without leaking to client.
 * - Missing bindings or credentials produce descriptive, controlled SERVICE_UNAVAILABLE errors.
 */

import { WorkersAIEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  CloudflareVectorSearchProvider,
  D1ChunkHydrationProvider,
  SemanticRetriever,
} from '../retrieval/index.ts'
import { CloudflareWorkersAIGenerationProvider } from './provider.ts'
import { GenerationProviderError } from './types.ts'

export interface CloudflareEnv {
  readonly AI?: unknown
  readonly VECTORIZE?: unknown
  readonly DB?: unknown
  readonly RATE_LIMITER?: unknown
  readonly CLOUDFLARE_ACCOUNT_ID?: string
  readonly CLOUDFLARE_API_TOKEN?: string
  readonly CLOUDFLARE_D1_DATABASE_ID?: string
  readonly CLOUDFLARE_VECTORIZE_INDEX_NAME?: string
  readonly BETTER_AUTH_SECRET?: string
  readonly BETTER_AUTH_URL?: string
  readonly GOOGLE_CLIENT_ID?: string
  readonly GOOGLE_CLIENT_SECRET?: string
}

export interface InfrastructureProviders {
  readonly embeddingProvider: WorkersAIEmbeddingProvider
  readonly vectorSearchProvider: CloudflareVectorSearchProvider
  readonly hydrationProvider: D1ChunkHydrationProvider
  readonly generationProvider: CloudflareWorkersAIGenerationProvider
  readonly retriever: SemanticRetriever
}

/**
 * Resolves Cloudflare execution environment by merging native Worker context
 * (via @opennextjs/cloudflare) with server-side process.env fallback.
 */
export async function resolveCloudflareEnv(): Promise<CloudflareEnv> {
  const merged: Record<string, unknown> = {}

  // 1. In Node.js environments (next dev, CLI, tests), inspect process.env for credentials and configuration
  if (typeof process !== 'undefined' && process.env) {
    if (process.env.CLOUDFLARE_ACCOUNT_ID) merged.CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID
    if (process.env.CLOUDFLARE_API_TOKEN) merged.CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN
    if (process.env.CLOUDFLARE_D1_DATABASE_ID) merged.CLOUDFLARE_D1_DATABASE_ID = process.env.CLOUDFLARE_D1_DATABASE_ID
    const vectorizeIndex = process.env.CLOUDFLARE_VECTORIZE_INDEX_NAME || process.env.CLOUDFLARE_VECTORIZE_INDEX
    if (vectorizeIndex) merged.CLOUDFLARE_VECTORIZE_INDEX_NAME = vectorizeIndex
    if (process.env.BETTER_AUTH_SECRET) merged.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET
    if (process.env.BETTER_AUTH_URL) merged.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL
    if (process.env.GOOGLE_CLIENT_ID) merged.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID
    if (process.env.GOOGLE_CLIENT_SECRET) merged.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET
  }

  // 2. In Cloudflare Workers runtime or OpenNext dev proxy, retrieve native platform context
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare')
    const ctx = await getCloudflareContext({ async: true })
    if (ctx?.env && typeof ctx.env === 'object') {
      const edgeEnv = ctx.env as Record<string, unknown>
      // Native edge bindings take precedence
      if (edgeEnv.AI) merged.AI = edgeEnv.AI
      if (edgeEnv.VECTORIZE) merged.VECTORIZE = edgeEnv.VECTORIZE
      if (edgeEnv.DB) merged.DB = edgeEnv.DB
      if (edgeEnv.RATE_LIMITER) merged.RATE_LIMITER = edgeEnv.RATE_LIMITER
      if (edgeEnv.CLOUDFLARE_ACCOUNT_ID) merged.CLOUDFLARE_ACCOUNT_ID = edgeEnv.CLOUDFLARE_ACCOUNT_ID
      if (edgeEnv.CLOUDFLARE_API_TOKEN) merged.CLOUDFLARE_API_TOKEN = edgeEnv.CLOUDFLARE_API_TOKEN
      if (edgeEnv.CLOUDFLARE_D1_DATABASE_ID) merged.CLOUDFLARE_D1_DATABASE_ID = edgeEnv.CLOUDFLARE_D1_DATABASE_ID
      const edgeVectorizeIndex = edgeEnv.CLOUDFLARE_VECTORIZE_INDEX_NAME || edgeEnv.CLOUDFLARE_VECTORIZE_INDEX
      if (edgeVectorizeIndex) merged.CLOUDFLARE_VECTORIZE_INDEX_NAME = edgeVectorizeIndex
      if (edgeEnv.BETTER_AUTH_SECRET) merged.BETTER_AUTH_SECRET = edgeEnv.BETTER_AUTH_SECRET as string
      if (edgeEnv.BETTER_AUTH_URL) merged.BETTER_AUTH_URL = edgeEnv.BETTER_AUTH_URL as string
      if (edgeEnv.GOOGLE_CLIENT_ID) merged.GOOGLE_CLIENT_ID = edgeEnv.GOOGLE_CLIENT_ID as string
      if (edgeEnv.GOOGLE_CLIENT_SECRET) merged.GOOGLE_CLIENT_SECRET = edgeEnv.GOOGLE_CLIENT_SECRET as string
    }
  } catch {
    // Non-Cloudflare runtime, build-time, or isolated unit-test environment
  }
  const isTest =
    typeof process !== 'undefined' &&
    (process.env.NODE_ENV === 'test' ||
      process.execArgv?.some((arg) => arg.startsWith('--test')) ||
      /\.test\.[cm]?[jt]sx?$/.test(process.argv?.[1] ?? '') ||
      process.env.ARCA_TEST === 'true')

  // 3. In non-test environments without bindings or explicit token, inspect local wrangler OAuth session
  if (!isTest && !merged.AI && !merged.CLOUDFLARE_API_TOKEN && typeof process !== 'undefined') {
    try {
      const fs = await import('node:fs')
      const path = await import('node:path')
      const appData = process.env.APPDATA || (process.env.HOME ? path.join(process.env.HOME, '.config') : '')
      if (appData) {
        const p = path.join(appData, 'xdg.config', '.wrangler', 'config', 'default.toml')
        if (fs.existsSync(p)) {
          const content = fs.readFileSync(p, 'utf-8')
          const m = content.match(/oauth_token\s*=\s*"([^"]+)"/)
          if (m?.[1]) {
            merged.CLOUDFLARE_API_TOKEN = m[1]
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  // 4. Resolve D1 database ID from wrangler.jsonc if unconfigured
  if (!merged.CLOUDFLARE_D1_DATABASE_ID && typeof process !== 'undefined') {
    try {
      const fs = await import('node:fs')
      if (fs.existsSync('wrangler.jsonc')) {
        const content = fs.readFileSync('wrangler.jsonc', 'utf-8')
        const sanitized = content.replace(/\/\/.*$/gm, '')
        const config = JSON.parse(sanitized)
        const d1Id = config.d1_databases?.[0]?.database_id
        if (d1Id && d1Id !== '00000000-0000-0000-0000-000000000000') {
          merged.CLOUDFLARE_D1_DATABASE_ID = d1Id
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return merged as CloudflareEnv
}

/**
 * Placeholder UUID used in wrangler.jsonc for local preview before remote provisioning.
 */
export const PLACEHOLDER_D1_DATABASE_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Instantiates the 4 core infrastructure providers required for semantic retrieval
 * and LLM generation from the resolved CloudflareEnv.
 *
 * Throws controlled GenerationProviderError (SERVICE_UNAVAILABLE) with actionable
 * configuration diagnostics if any required binding/credential is absent.
 */
export function createInfrastructureProviders(env?: CloudflareEnv): InfrastructureProviders {
  if (!env) {
    throw new GenerationProviderError(
      'Cloudflare infrastructure environment is not configured.',
      'SERVICE_UNAVAILABLE'
    )
  }

  // 1. Embedding Provider
  let embeddingProvider: WorkersAIEmbeddingProvider
  if (env.AI) {
    // @ts-expect-error OpenNext / Cloudflare binding type
    embeddingProvider = new WorkersAIEmbeddingProvider({ binding: env.AI })
  } else if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    embeddingProvider = new WorkersAIEmbeddingProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
    })
  } else {
    throw new GenerationProviderError(
      'Workers AI embedding provider not configured. Ensure "AI" binding is defined in wrangler.jsonc for Worker runtime or set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in environment for local Node development.',
      'SERVICE_UNAVAILABLE'
    )
  }

  // 2. Vector Search Provider
  let vectorSearchProvider: CloudflareVectorSearchProvider
  if (env.VECTORIZE) {
    // @ts-expect-error OpenNext / Cloudflare binding type
    vectorSearchProvider = new CloudflareVectorSearchProvider({ binding: env.VECTORIZE })
  } else if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    const vectorizeIndexName =
      env.CLOUDFLARE_VECTORIZE_INDEX_NAME && env.CLOUDFLARE_VECTORIZE_INDEX_NAME.trim().length > 0
        ? env.CLOUDFLARE_VECTORIZE_INDEX_NAME
        : 'arca-knowledge-base'

    vectorSearchProvider = new CloudflareVectorSearchProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
      vectorizeIndexName,
    })
  } else {
    throw new GenerationProviderError(
      'Vectorize provider not configured. Ensure "VECTORIZE" binding is defined in wrangler.jsonc for Worker runtime or set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in environment for local Node development.',
      'SERVICE_UNAVAILABLE'
    )
  }

  // 3. Chunk Hydration Provider
  let hydrationProvider: D1ChunkHydrationProvider
  if (env.DB) {
    // @ts-expect-error OpenNext / Cloudflare binding type
    hydrationProvider = new D1ChunkHydrationProvider({ binding: env.DB })
  } else if (
    env.CLOUDFLARE_ACCOUNT_ID &&
    env.CLOUDFLARE_API_TOKEN &&
    env.CLOUDFLARE_D1_DATABASE_ID &&
    env.CLOUDFLARE_D1_DATABASE_ID !== PLACEHOLDER_D1_DATABASE_ID
  ) {
    hydrationProvider = new D1ChunkHydrationProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
      d1DatabaseId: env.CLOUDFLARE_D1_DATABASE_ID,
    })
  } else if (env.CLOUDFLARE_D1_DATABASE_ID === PLACEHOLDER_D1_DATABASE_ID) {
    throw new GenerationProviderError(
      'D1 database ID is set to placeholder "00000000-0000-0000-0000-000000000000". Provision your D1 database with "npx wrangler d1 create arca-knowledge-db" and set the resulting database_id UUID.',
      'SERVICE_UNAVAILABLE'
    )
  } else {
    throw new GenerationProviderError(
      'D1 hydration provider not configured. Ensure "DB" binding is defined in wrangler.jsonc for Worker runtime or set CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and CLOUDFLARE_D1_DATABASE_ID in environment for local Node development.',
      'SERVICE_UNAVAILABLE'
    )
  }

  // 4. Generation Provider
  let generationProvider: CloudflareWorkersAIGenerationProvider
  if (env.AI) {
    // @ts-expect-error OpenNext / Cloudflare binding type
    generationProvider = new CloudflareWorkersAIGenerationProvider({ binding: env.AI })
  } else if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_API_TOKEN) {
    generationProvider = new CloudflareWorkersAIGenerationProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
    })
  } else {
    throw new GenerationProviderError(
      'Workers AI generation provider not configured. Ensure "AI" binding is defined in wrangler.jsonc for Worker runtime or set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in environment for local Node development.',
      'SERVICE_UNAVAILABLE'
    )
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  return {
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
    generationProvider,
    retriever,
  }
}
