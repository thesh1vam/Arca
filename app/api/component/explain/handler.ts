/**
 * Component Explanation Request Handler (Phase 8 / Phase 11.1)
 *
 * Implements the edge handler logic for POST /api/component/explain,
 * supporting explainer injection for deterministic unit testing and error mapping verification.
 */

import type { ExplainComponentRequest } from '../../../../contracts/explain.ts'
import {
  ArchitectureValidationError,
  ComponentExplainer,
  ComponentNotFoundError,
  createInfrastructureProviders,
  GenerationParsingError,
  GenerationProviderError,
  resolveCloudflareEnv,
} from '../../../../generation/index.ts'
import type { CloudflareEnv } from '../../../../generation/index.ts'
import {
  explainComponentRequestSchema,
  explainComponentResponseSchema,
} from '../../../../validation/contracts.ts'

import { readBoundedJsonBody } from '../../request.ts'

export function createProductionExplainer(env?: CloudflareEnv): ComponentExplainer {
  const { retriever, generationProvider } = createInfrastructureProviders(env)
  return new ComponentExplainer({
    retriever,
    generationProvider,
  })
}

export async function handleExplainRequest(
  request: Request,
  explainerOverride?: ComponentExplainer
): Promise<Response> {
  // 1. Bounded body consumption & JSON parsing (100 KB limit)
  const bodyResult = await readBoundedJsonBody(request)
  if (!bodyResult.success) {
    return bodyResult.response
  }
  const body = bodyResult.data

  // 2. Validate request payload against canonical schema
  const validation = explainComponentRequestSchema.safeParse(body)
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
          message: 'Invalid component explanation request payload.',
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

  const requestData = validation.data as ExplainComponentRequest

  // 3. Verify component existence in the provided architecture
  const targetComponent = requestData.architecture.components.find(
    (c) => c.id === requestData.componentId
  )
  if (!targetComponent) {
    return Response.json(
      {
        success: false,
        error: {
          code: 'RESOURCE_NOT_FOUND',
          message: `Component "${requestData.componentId}" was not found in the provided architecture.`,
          statusCode: 404,
        },
      },
      {
        status: 404,
        headers: { 'Cache-Control': 'no-store' },
      }
    )
  }

  // 4. Fast-path: Reuse existing architecture context if sufficient (Subphase 8.2)
  if (!requestData.forceGeneration && ComponentExplainer.canReuseArchitectureContext(targetComponent, requestData)) {
    try {
      const result = ComponentExplainer.buildExplanationFromArchitectureContext(
        targetComponent,
        requestData.architecture,
        requestData.focus ?? 'overview'
      )
      const validated = explainComponentResponseSchema.parse(result)
      return Response.json(
        {
          success: true,
          data: validated,
        },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        }
      )
    } catch (err) {
      if (err instanceof ArchitectureValidationError) {
        if (err.stage === 'output') {
          return Response.json(
            {
              success: false,
              error: {
                code: 'INTERNAL_ERROR',
                message: `Synthesized explanation error: ${err.message}`,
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
      throw err
    }
  }

  // 5. Otherwise, resolve Cloudflare environment and instantiate explainer (or use test override)
  let explainer: ComponentExplainer
  if (explainerOverride) {
    explainer = explainerOverride
  } else {
    try {
      const env = await resolveCloudflareEnv()
      explainer = createProductionExplainer(env)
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
            message: 'Failed to initialize explanation service.',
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

  // 6. Execute explanation pipeline
  try {
    const result = await explainer.explain(requestData)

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
          message: 'An unexpected error occurred during component explanation.',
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
