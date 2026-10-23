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
  createInfrastructureProviders,
  GenerationParsingError,
  GenerationProviderError,
  resolveCloudflareEnv,
} from '../../../../generation/index.ts'
import type { CloudflareEnv } from '../../../../generation/index.ts'
import { generateArchitectureRequestSchema } from '../../../../validation/contracts.ts'

function createProductionGenerator(env?: CloudflareEnv): ArchitectureGenerator {
  const { retriever, generationProvider } = createInfrastructureProviders(env)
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
