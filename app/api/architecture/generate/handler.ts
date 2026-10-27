/**
 * Architecture Generation Request Handler (Phase 6 / Phase 11.1)
 *
 * Implements the edge handler logic for POST /api/architecture/generate,
 * supporting generator injection for deterministic unit testing and error mapping verification.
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
import { MAX_REQUEST_BODY_BYTES, readBoundedJsonBody } from '../../request.ts'

export { MAX_REQUEST_BODY_BYTES }

export function createProductionGenerator(env?: CloudflareEnv): ArchitectureGenerator {
  const { retriever, generationProvider } = createInfrastructureProviders(env)
  return new ArchitectureGenerator({
    retriever,
    generationProvider,
  })
}

export async function handleGenerateRequest(
  request: Request,
  generatorOverride?: ArchitectureGenerator
): Promise<Response> {
  // 1. Bounded body consumption & JSON parsing (100 KB limit)
  const bodyResult = await readBoundedJsonBody(request, MAX_REQUEST_BODY_BYTES)
  if (!bodyResult.success) {
    return bodyResult.response
  }
  const body = bodyResult.data

  // 2. Validate request payload against canonical Zod schema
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

  // 2. Initialize generator with runtime Cloudflare bindings or test override
  let generator: ArchitectureGenerator
  if (generatorOverride) {
    generator = generatorOverride
  } else {
    try {
      const env = await resolveCloudflareEnv()
      generator = createProductionGenerator(env)
    } catch (err) {
      if (err instanceof GenerationProviderError) {
        const statusCode = err.code === 'RATE_LIMITED' ? 429 : 503
        return Response.json(
          {
            success: false,
            error: {
              code: err.code,
              message: err.message,
              statusCode,
            },
          },
          {
            status: statusCode,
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
    if (err instanceof GenerationParsingError) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: `Generation model output error: ${err.message}`,
            statusCode: 500,
          },
        },
        {
          status: 500,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    if (
      err instanceof ArchitectureIntegrityError ||
      err instanceof ArchitectureGroundingError
    ) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: `Generated architecture integrity violation: ${err.message}`,
            statusCode: 500,
          },
        },
        {
          status: 500,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    if (err instanceof ArchitectureValidationError) {
      if (err.stage === 'output') {
        return Response.json(
          {
            success: false,
            error: {
              code: 'INTERNAL_ERROR',
              message: `Generation model output error: ${err.message}`,
              statusCode: 500,
              details: err.details,
            },
          },
          {
            status: 500,
            headers: { 'Cache-Control': 'no-store' },
          }
        )
      }

      return Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: err.message,
            statusCode: 400,
            details: err.details,
          },
        },
        {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

    if (err instanceof GenerationProviderError) {
      const statusCode = err.code === 'RATE_LIMITED' ? 429 : 503
      return Response.json(
        {
          success: false,
          error: {
            code: err.code,
            message: err.message,
            statusCode,
          },
        },
        {
          status: statusCode,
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
