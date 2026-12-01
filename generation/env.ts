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
import type { VectorizeIndexBinding } from '../retrieval/vector-search.ts'
import { CloudflareWorkersAIGenerationProvider } from './provider.ts'
import { GenerationProviderError } from './types.ts'

export type VectorizeIndex = VectorizeIndexBinding | { query?: (...args: any[]) => any;[key: string]: unknown }

export interface CloudflareEnv {
  readonly AI?: unknown
  readonly VECTORIZE?: VectorizeIndex
  readonly VECTOR_INDEX?: VectorizeIndex
  readonly DB?: unknown
  readonly KV_CACHE?: unknown
  readonly RATE_LIMITER?: unknown
  readonly CLOUDFLARE_ACCOUNT_ID?: string
  readonly CLOUDFLARE_API_TOKEN?: string
  readonly CLOUDFLARE_D1_DATABASE_ID?: string
  readonly CLOUDFLARE_VECTORIZE_INDEX_NAME?: string
  readonly AI_GATEWAY_ID?: string
  readonly CRON_SECRET?: string
  readonly BETTER_AUTH_SECRET?: string
  readonly BETTER_AUTH_URL?: string
  readonly GOOGLE_CLIENT_ID?: string
  readonly GOOGLE_CLIENT_SECRET?: string
  readonly [key: string]: unknown
}

export interface InfrastructureProviders {
  readonly embeddingProvider: WorkersAIEmbeddingProvider
  readonly vectorSearchProvider: CloudflareVectorSearchProvider
  readonly hydrationProvider: D1ChunkHydrationProvider
  readonly generationProvider: CloudflareWorkersAIGenerationProvider
  readonly retriever: SemanticRetriever
}

/**
 * Validates that an object conforms to minimal D1 database interface.
 */
export function isValidD1Database(db: unknown): boolean {
  if (!db || typeof db !== 'object') return false
  const candidate = db as Record<string, unknown>
  return typeof candidate.prepare === 'function'
}

/**
 * Validates that an object conforms to minimal VectorizeIndex interface.
 */
export function isValidVectorizeIndex(index: unknown): index is VectorizeIndex {
  if (!index || typeof index !== 'object') return false
  const candidate = index as Record<string, unknown>
  return typeof candidate.query === 'function'
}

/**
 * Validates that an object conforms to minimal Workers AI interface.
 */
export function isValidWorkersAi(ai: unknown): boolean {
  if (!ai || typeof ai !== 'object') return false
  const candidate = ai as Record<string, unknown>
  return typeof candidate.run === 'function'
}

/**
 * Validates that an object conforms to minimal KVNamespace interface.
 */
export function isValidKvNamespace(kv: unknown): boolean {
  if (!kv || typeof kv !== 'object') return false
  const candidate = kv as Record<string, unknown>
  return typeof candidate.get === 'function' && typeof candidate.put === 'function'
}

/**
 * Extracts environment configuration and bindings from process.env (Node / Vitest / Next.js local fallback).
 */
export function getProcessEnvFallback(): CloudflareEnv {
  if (typeof process === 'undefined' || !process.env) {
    return {}
  }

  const envRecord: Record<string, unknown> = {}

  if (process.env.CLOUDFLARE_ACCOUNT_ID) envRecord.CLOUDFLARE_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID
  if (process.env.CLOUDFLARE_API_TOKEN) envRecord.CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN
  if (process.env.CLOUDFLARE_D1_DATABASE_ID) envRecord.CLOUDFLARE_D1_DATABASE_ID = process.env.CLOUDFLARE_D1_DATABASE_ID
  const vectorizeIndex = process.env.CLOUDFLARE_VECTORIZE_INDEX_NAME || process.env.CLOUDFLARE_VECTORIZE_INDEX
  if (vectorizeIndex) envRecord.CLOUDFLARE_VECTORIZE_INDEX_NAME = vectorizeIndex
  if (process.env.AI_GATEWAY_ID) envRecord.AI_GATEWAY_ID = process.env.AI_GATEWAY_ID
  if (process.env.CRON_SECRET) envRecord.CRON_SECRET = process.env.CRON_SECRET
  if (process.env.BETTER_AUTH_SECRET) envRecord.BETTER_AUTH_SECRET = process.env.BETTER_AUTH_SECRET
  if (process.env.BETTER_AUTH_URL) envRecord.BETTER_AUTH_URL = process.env.BETTER_AUTH_URL
  if (process.env.GOOGLE_CLIENT_ID) envRecord.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID
  if (process.env.GOOGLE_CLIENT_SECRET) envRecord.GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET

  // Copy any binding instances if attached to global process.env in mock environments
  const candidateEnv = process.env as Record<string, unknown>
  if (isValidWorkersAi(candidateEnv.AI)) {
    envRecord.AI = candidateEnv.AI
  }
  if (isValidVectorizeIndex(candidateEnv.VECTORIZE)) {
    envRecord.VECTORIZE = candidateEnv.VECTORIZE as VectorizeIndex
  }
  if (isValidVectorizeIndex(candidateEnv.VECTOR_INDEX)) {
    envRecord.VECTOR_INDEX = candidateEnv.VECTOR_INDEX as VectorizeIndex
  }
  if (isValidD1Database(candidateEnv.DB)) {
    envRecord.DB = candidateEnv.DB
  }
  if (isValidKvNamespace(candidateEnv.KV_CACHE)) {
    envRecord.KV_CACHE = candidateEnv.KV_CACHE
  }
  if (candidateEnv.RATE_LIMITER) {
    envRecord.RATE_LIMITER = candidateEnv.RATE_LIMITER
  }

  return envRecord as CloudflareEnv
}

/**
 * Normalizes Vectorize bindings so VECTORIZE and VECTOR_INDEX mirror each other.
 */
export function normalizeVectorizeBindings(env: Record<string, unknown>): CloudflareEnv {
  const hasVectorize = isValidVectorizeIndex(env.VECTORIZE)
  const hasVectorIndex = isValidVectorizeIndex(env.VECTOR_INDEX)

  if (hasVectorize && !hasVectorIndex) {
    env.VECTOR_INDEX = env.VECTORIZE
  } else if (hasVectorIndex && !hasVectorize) {
    env.VECTORIZE = env.VECTOR_INDEX
  }

  return env as CloudflareEnv
}

/**
 * Resolves Cloudflare execution environment by merging native Worker context
 * (via @opennextjs/cloudflare) with server-side process.env fallback.
 */
export async function resolveCloudflareEnv(explicitEnv?: CloudflareEnv): Promise<CloudflareEnv> {
  if (explicitEnv) {
    return normalizeVectorizeBindings({ ...explicitEnv })
  }

  const merged: Record<string, unknown> = { ...getProcessEnvFallback() }

  // 2. In Cloudflare Workers runtime or OpenNext dev proxy, retrieve native platform context
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare')
    const ctx = await getCloudflareContext({ async: true })
    if (ctx?.env && typeof ctx.env === 'object') {
      const edgeEnv = ctx.env as Record<string, unknown>
      // Native edge bindings take precedence
      if (edgeEnv.AI) merged.AI = edgeEnv.AI
      if (edgeEnv.VECTORIZE) merged.VECTORIZE = edgeEnv.VECTORIZE
      if (edgeEnv.VECTOR_INDEX) merged.VECTOR_INDEX = edgeEnv.VECTOR_INDEX
      if (edgeEnv.DB) merged.DB = edgeEnv.DB
      if (edgeEnv.KV_CACHE) merged.KV_CACHE = edgeEnv.KV_CACHE
      if (edgeEnv.RATE_LIMITER) merged.RATE_LIMITER = edgeEnv.RATE_LIMITER
      if (edgeEnv.CLOUDFLARE_ACCOUNT_ID) merged.CLOUDFLARE_ACCOUNT_ID = edgeEnv.CLOUDFLARE_ACCOUNT_ID
      if (edgeEnv.CLOUDFLARE_API_TOKEN) merged.CLOUDFLARE_API_TOKEN = edgeEnv.CLOUDFLARE_API_TOKEN
      if (edgeEnv.CLOUDFLARE_D1_DATABASE_ID) merged.CLOUDFLARE_D1_DATABASE_ID = edgeEnv.CLOUDFLARE_D1_DATABASE_ID
      const edgeVectorizeIndex = edgeEnv.CLOUDFLARE_VECTORIZE_INDEX_NAME || edgeEnv.CLOUDFLARE_VECTORIZE_INDEX
      if (edgeVectorizeIndex) merged.CLOUDFLARE_VECTORIZE_INDEX_NAME = edgeVectorizeIndex
      if (edgeEnv.AI_GATEWAY_ID) merged.AI_GATEWAY_ID = edgeEnv.AI_GATEWAY_ID as string
      if (edgeEnv.CRON_SECRET) merged.CRON_SECRET = edgeEnv.CRON_SECRET as string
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

  return normalizeVectorizeBindings(merged)
}

/**
 * Diagnostic summary of available Cloudflare bindings.
 * Sanitizes all output to prevent secret leakage.
 */
export interface BindingDiagnostics {
  readonly hasWorkersAi: boolean
  readonly hasVectorize: boolean
  readonly hasD1: boolean
  readonly hasKvCache: boolean
  readonly hasRateLimiter: boolean
  readonly hasRestApiToken: boolean
  readonly hasAccountId: boolean
  readonly hasAiGateway: boolean
}

export function inspectBindings(env?: CloudflareEnv): BindingDiagnostics {
  const e = env ?? {}
  return {
    hasWorkersAi: isValidWorkersAi(e.AI),
    hasVectorize: isValidVectorizeIndex(e.VECTORIZE) || isValidVectorizeIndex(e.VECTOR_INDEX),
    hasD1: isValidD1Database(e.DB),
    hasKvCache: isValidKvNamespace(e.KV_CACHE),
    hasRateLimiter: Boolean(e.RATE_LIMITER),
    hasRestApiToken: Boolean(e.CLOUDFLARE_API_TOKEN && e.CLOUDFLARE_API_TOKEN.trim().length > 0),
    hasAccountId: Boolean(e.CLOUDFLARE_ACCOUNT_ID && e.CLOUDFLARE_ACCOUNT_ID.trim().length > 0),
    hasAiGateway: Boolean(e.AI_GATEWAY_ID && e.AI_GATEWAY_ID.trim().length > 0),
  }
}

/**
 * Placeholder UUID used in wrangler.jsonc for local preview before remote provisioning.
 */
export const PLACEHOLDER_D1_DATABASE_ID = '00000000-0000-0000-0000-000000000000'

export interface ProductionReadinessReport {
  readonly ready: boolean
  readonly errors: string[]
  readonly warnings: string[]
}

const KNOWN_DEV_OR_PLACEHOLDER_SECRETS = new Set<string>([
  'arca-production-authentication-secret-key-32-chars!',
  'dev-secret',
  'test-secret',
  'changeme',
  'placeholder',
  'replace-me',
  'replace_me',
  'your-secret-here',
  'your_secret_here',
  '<secret>',
  PLACEHOLDER_D1_DATABASE_ID,
])

function isPlaceholderOrDevValue(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) return true
  const lower = trimmed.toLowerCase()
  if (KNOWN_DEV_OR_PLACEHOLDER_SECRETS.has(lower)) return true
  if (/^(dev|test|placeholder|changeme|replace[-_]me)[-_]?(secret|token|id|key)?$/i.test(trimmed)) {
    return true
  }
  if (/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(trimmed)) {
    return true
  }
  return false
}

function isValidRateLimiterBinding(rl: unknown): boolean {
  if (!rl || typeof rl !== 'object') return false
  const candidate = rl as Record<string, unknown>
  return typeof candidate.limit === 'function'
}

/**
 * Validates production deployment readiness for Cloudflare secrets, auth origin,
 * and Worker bindings (or REST fallback credentials).
 * Never echoes secret or credential values in errors or warnings.
 */
export function validateProductionReadiness(env?: CloudflareEnv): ProductionReadinessReport {
  const e = env ?? {}
  const errors: string[] = []
  const warnings: string[] = []

  // 1. Required secrets
  const requiredSecrets = [
    'CRON_SECRET',
    'BETTER_AUTH_SECRET',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
  ] as const

  for (const key of requiredSecrets) {
    const raw = e[key]
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      errors.push(`Missing required secret: ${key}`)
      continue
    }
    if (isPlaceholderOrDevValue(raw)) {
      errors.push(`Invalid development or placeholder value configured for secret: ${key}`)
      continue
    }
    if (key === 'BETTER_AUTH_SECRET' && raw.trim().length < 32) {
      warnings.push('BETTER_AUTH_SECRET is shorter than 32 characters; use a 32+ character secret in production.')
    }
  }

  // 2. Recommended production origin
  const authUrlRaw = e.BETTER_AUTH_URL
  if (typeof authUrlRaw !== 'string' || authUrlRaw.trim().length === 0) {
    warnings.push(
      'Recommended variable BETTER_AUTH_URL is unset; OAuth baseURL will fall back to incoming request origin.'
    )
  } else {
    try {
      const parsed = new URL(authUrlRaw.trim())
      if (parsed.protocol !== 'https:') {
        warnings.push('BETTER_AUTH_URL should use https:// in production.')
      }
    } catch {
      warnings.push(
        'BETTER_AUTH_URL is malformed; expected a valid https:// origin URL such as https://arca.example.com.'
      )
    }
  }

  // 3. Native Worker bindings vs. REST fallback credentials
  const hasDbBinding = isValidD1Database(e.DB)
  const hasVectorizeBinding = isValidVectorizeIndex(e.VECTORIZE ?? e.VECTOR_INDEX)
  const hasAiBinding = isValidWorkersAi(e.AI)
  const hasRateLimiterBinding = isValidRateLimiterBinding(e.RATE_LIMITER)

  const hasAccountId =
    typeof e.CLOUDFLARE_ACCOUNT_ID === 'string' && !isPlaceholderOrDevValue(e.CLOUDFLARE_ACCOUNT_ID)
  const hasApiToken =
    typeof e.CLOUDFLARE_API_TOKEN === 'string' && !isPlaceholderOrDevValue(e.CLOUDFLARE_API_TOKEN)
  const hasD1Id =
    typeof e.CLOUDFLARE_D1_DATABASE_ID === 'string' && !isPlaceholderOrDevValue(e.CLOUDFLARE_D1_DATABASE_ID)
  const hasRestAuth = hasAccountId && hasApiToken

  if (!hasDbBinding && !(hasRestAuth && hasD1Id)) {
    errors.push(
      'Missing D1 configuration: provide native DB binding or valid CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, and CLOUDFLARE_D1_DATABASE_ID.'
    )
  } else if (!hasDbBinding) {
    warnings.push(
      'Native DB binding is absent (REST fallback active); Better Auth requires native DB binding in Cloudflare Workers production.'
    )
  }

  if (!hasVectorizeBinding && !hasRestAuth) {
    errors.push(
      'Missing Vectorize configuration: provide native VECTORIZE (or VECTOR_INDEX) binding or valid CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.'
    )
  }

  if (!hasAiBinding && !hasRestAuth) {
    errors.push(
      'Missing Workers AI configuration: provide native AI binding or valid CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.'
    )
  }

  if (!hasRateLimiterBinding) {
    warnings.push(
      'RATE_LIMITER binding is unconfigured; rate limiting will fall back to per-isolate in-memory counters.'
    )
  }

  return {
    ready: errors.length === 0,
    errors,
    warnings,
  }
}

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
  const vectorizeBinding = env.VECTORIZE ?? env.VECTOR_INDEX
  if (isValidVectorizeIndex(vectorizeBinding)) {
    vectorSearchProvider = new CloudflareVectorSearchProvider({ binding: vectorizeBinding as VectorizeIndexBinding })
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
  } else if (vectorizeBinding && typeof vectorizeBinding === 'object') {
    vectorSearchProvider = new CloudflareVectorSearchProvider({ binding: vectorizeBinding as VectorizeIndexBinding })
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
