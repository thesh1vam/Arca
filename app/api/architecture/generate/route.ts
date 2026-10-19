/**
 * Architecture Generation API Endpoint (Phase 6)
 *
 * Route: POST /api/architecture/generate
 * Contract: GenerateArchitectureRequest -> ApiResponse<GenerateArchitectureResponse>
 *
 * Synthesizes grounded system designs using Cloudflare Workers AI and Phase 5 retrieval.
 */

import type { GenerateArchitectureRequest } from '../../../../contracts/architecture.ts'
import {
  ArchitectureGenerator,
  ArchitectureGroundingError,
  ArchitectureIntegrityError,
  ArchitectureValidationError,
  CloudflareWorkersAIGenerationProvider,
  GenerationParsingError,
  GenerationProviderError,
} from '../../../../generation/index.ts'
import { WorkersAIEmbeddingProvider } from '../../../../ingestion/embeddings.ts'
import {
  CloudflareVectorSearchProvider,
  D1ChunkHydrationProvider,
  SemanticRetriever,
} from '../../../../retrieval/index.ts'
import { generateArchitectureRequestSchema } from '../../../../validation/contracts.ts'

interface CloudflareEnv {
  readonly AI?: unknown
  readonly VECTORIZE?: unknown
  readonly DB?: unknown
  readonly CLOUDFLARE_ACCOUNT_ID?: string
  readonly CLOUDFLARE_API_TOKEN?: string
  readonly CLOUDFLARE_D1_DATABASE_ID?: string
  readonly CLOUDFLARE_VECTORIZE_INDEX_NAME?: string
}

async function resolveCloudflareEnv(): Promise<CloudflareEnv | undefined> {
  try {
    const { getCloudflareContext } = await import('@opennextjs/cloudflare')
    const ctx = await getCloudflareContext({ async: true })
    if (ctx?.env) {
      return ctx.env as CloudflareEnv
    }
  } catch {
    // Non-Cloudflare / build-time environment
  }

  // Fallback to process.env if available (Node.js runtime / local CLI)
  if (typeof process !== 'undefined' && process.env) {
    return {
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
      CLOUDFLARE_VECTORIZE_INDEX_NAME: process.env.CLOUDFLARE_VECTORIZE_INDEX_NAME,
    }
  }

  return undefined
}

function createProductionGenerator(env?: CloudflareEnv): ArchitectureGenerator {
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
      'Workers AI embedding provider not configured (missing AI binding or API credentials).',
      'SERVICE_UNAVAILABLE'
    )
  }

  // 2. Vector Search Provider
  let vectorSearchProvider: CloudflareVectorSearchProvider
  if (env.VECTORIZE) {
    // @ts-expect-error OpenNext / Cloudflare binding type
    vectorSearchProvider = new CloudflareVectorSearchProvider({ binding: env.VECTORIZE })
  } else if (
    env.CLOUDFLARE_ACCOUNT_ID &&
    env.CLOUDFLARE_API_TOKEN &&
    env.CLOUDFLARE_VECTORIZE_INDEX_NAME
  ) {
    vectorSearchProvider = new CloudflareVectorSearchProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
      vectorizeIndexName: env.CLOUDFLARE_VECTORIZE_INDEX_NAME,
    })
  } else {
    throw new GenerationProviderError(
      'Vectorize provider not configured (missing VECTORIZE binding or API credentials).',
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
    env.CLOUDFLARE_D1_DATABASE_ID
  ) {
    hydrationProvider = new D1ChunkHydrationProvider({
      accountId: env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: env.CLOUDFLARE_API_TOKEN,
      d1DatabaseId: env.CLOUDFLARE_D1_DATABASE_ID,
    })
  } else {
    throw new GenerationProviderError(
      'D1 hydration provider not configured (missing DB binding or API credentials).',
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
      'Workers AI text generation provider not configured (missing AI binding or API credentials).',
      'SERVICE_UNAVAILABLE'
    )
  }

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  return new ArchitectureGenerator({
    retriever,
    generationProvider,
  })
}

const MAX_REQUEST_BODY_BYTES = 100_000

export async function POST(request: Request): Promise<Response> {
  // 1. Enforce request size bound via Content-Length header if present
  const contentLengthHeader = request.headers.get('content-length')
  if (contentLengthHeader) {
    const parsedLength = parseInt(contentLengthHeader, 10)
    if (!Number.isNaN(parsedLength) && parsedLength > MAX_REQUEST_BODY_BYTES) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: `Request payload exceeds maximum allowed size (${MAX_REQUEST_BODY_BYTES} bytes).`,
            statusCode: 413,
          },
        },
        {
          status: 413,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }
  }

  let bodyText: string
  try {
    bodyText = await request.text()
  } catch {
    return Response.json(
      {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Failed to read request body stream.',
          statusCode: 400,
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  if (bodyText.length > MAX_REQUEST_BODY_BYTES) {
    return Response.json(
      {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: `Request payload exceeds maximum allowed size (${MAX_REQUEST_BODY_BYTES} bytes).`,
          statusCode: 413,
        },
      },
      {
        status: 413,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  let body: unknown
  try {
    body = JSON.parse(bodyText)
  } catch {
    return Response.json(
      {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Malformed JSON request body.',
          statusCode: 400,
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  // 1. Validate request payload against canonical Zod schema
  const validation = generateArchitectureRequestSchema.safeParse(body)
  if (!validation.success) {
    const details = validation.error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
      code: i.code,
    }))

    return Response.json(
      {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Invalid architecture generation request payload.',
          statusCode: 400,
          details,
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  // 2. Initialize generator with runtime Cloudflare bindings
  let generator: ArchitectureGenerator
  try {
    const env = await resolveCloudflareEnv()
    generator = createProductionGenerator(env)
  } catch (err) {
    if (err instanceof GenerationProviderError) {
      return Response.json(
        {
          success: false,
          error: {
            code: err.code,
            message: err.message,
            statusCode: 503,
          },
        },
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    return Response.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to initialize architecture generation service.',
          statusCode: 500,
        },
      },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  // 3. Execute generation pipeline
  try {
    const result = await generator.generate(validation.data as GenerateArchitectureRequest)

    return Response.json(
      {
        success: true,
        data: result,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  } catch (err) {
    if (
      err instanceof GenerationParsingError ||
      err instanceof ArchitectureValidationError ||
      err instanceof ArchitectureIntegrityError ||
      err instanceof ArchitectureGroundingError
    ) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: err.message,
            statusCode: 400,
            details:
              err instanceof ArchitectureValidationError ? err.details : undefined,
          },
        },
        {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    if (err instanceof GenerationProviderError) {
      return Response.json(
        {
          success: false,
          error: {
            code: err.code,
            message: err.message,
            statusCode: 503,
          },
        },
        {
          status: 503,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    return Response.json(
      {
        success: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: 'An unexpected error occurred during architecture generation.',
          statusCode: 500,
        },
      },
      {
        status: 500,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }
}
