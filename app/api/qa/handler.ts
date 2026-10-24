/**
 * Architecture-Aware Q&A Request Handler (Phase 9)
 *
 * Implements the core edge handler logic for POST /api/qa, supporting
 * engine injection for deterministic unit testing and error mapping verification.
 */

import type { QaRequest } from '../../../contracts/qa.ts'
import {
  ArchitectureQaEngine,
  ArchitectureValidationError,
  ComponentNotFoundError,
  createInfrastructureProviders,
  GenerationError,
  GenerationParsingError,
  GenerationProviderError,
  PromptContextOverflowError,
  resolveCloudflareEnv,
} from '../../../generation/index.ts'
import type { CloudflareEnv } from '../../../generation/index.ts'
import { qaRequestSchema } from '../../../validation/contracts.ts'

export function createProductionQaEngine(env?: CloudflareEnv): ArchitectureQaEngine {
  const { retriever, generationProvider } = createInfrastructureProviders(env)
  return new ArchitectureQaEngine({
    retriever,
    generationProvider,
  })
}

export async function handleQaRequest(
  request: Request,
  engineOverride?: ArchitectureQaEngine
): Promise<Response> {
  // 1. Defensively parse request JSON
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json(
      {
        success: false,
        error: {
          code: 'INVALID_INPUT',
          message: 'Malformed JSON payload in request body.',
          statusCode: 400,
        },
      },
      {
        status: 400,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  // 2. Validate request payload against canonical schema
  const validation = qaRequestSchema.safeParse(body)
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
          message: 'Invalid architecture Q&A request payload.',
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

  const requestData = validation.data as QaRequest

  // 3. Verify selected component existence if an ID was specified
  if (requestData.selectedComponentId) {
    const componentExists = requestData.architecture.components.some(
      (c) => c.id === requestData.selectedComponentId
    )
    if (!componentExists) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'RESOURCE_NOT_FOUND',
            message: `Component "${requestData.selectedComponentId}" was not found in the provided architecture.`,
            statusCode: 404,
          },
        },
        {
          status: 404,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }
  }

  // 4. Resolve Cloudflare environment and instantiate Q&A engine
  let engine: ArchitectureQaEngine
  if (engineOverride) {
    engine = engineOverride
  } else {
    try {
      const env = await resolveCloudflareEnv()
      engine = createProductionQaEngine(env)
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
            message: 'Failed to initialize architecture Q&A service.',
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

  // 5. Execute Q&A reasoning pipeline
  try {
    const result = await engine.answer(requestData)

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
    if (err instanceof ComponentNotFoundError) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'RESOURCE_NOT_FOUND',
            message: err.message,
            statusCode: 404,
          },
        },
        {
          status: 404,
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

    if (err instanceof PromptContextOverflowError) {
      return Response.json(
        {
          success: false,
          error: {
            code: 'INVALID_INPUT',
            message: err.message,
            statusCode: 400,
          },
        },
        {
          status: 400,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    }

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

    if (err instanceof ArchitectureValidationError) {
      // Discriminator: Server-side model output schema violation vs client-side input validation failure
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

    if (err instanceof GenerationError) {
      const statusCode =
        err.code === 'RATE_LIMITED'
          ? 429
          : err.code === 'SERVICE_UNAVAILABLE'
          ? 503
          : err.code === 'RESOURCE_NOT_FOUND'
          ? 404
          : err.code === 'INVALID_INPUT'
          ? 400
          : 500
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
          message: 'An unexpected error occurred during architecture Q&A.',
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
