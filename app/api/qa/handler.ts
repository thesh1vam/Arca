/**
 * Architecture-Aware Q&A Request Handler (Phase 9 / Phase 11.1 / Phase 11.2 / Phase 11.3)
 *
 * Implements the core edge handler logic for POST /api/qa, supporting
 * engine injection for deterministic unit testing, error mapping verification,
 * structured observability (request correlation, latency measurement, Server-Timing),
 * and proactive rate limiting to protect Workers AI / Vectorize / D1 resources.
 */

import { authenticateRequest, type AuthContext } from '../../../auth/index.ts'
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
import type { CloudflareEnv, GenerationUsage, EmbeddingTelemetry } from '../../../generation/index.ts'
import { qaRequestSchema } from '../../../validation/contracts.ts'
import { classifyDependency, createResponseAnnotator } from '../logger.ts'
import {
  applyRateLimitHeaders,
  createRateLimitErrorResponse,
  RATE_LIMIT_CONFIGS,
  resolveRateLimiter,
  type RateLimiter,
} from '../rate-limiter.ts'
import { readBoundedJsonBody } from '../request.ts'

export function createProductionQaEngine(env?: CloudflareEnv): ArchitectureQaEngine {
  const { retriever, generationProvider } = createInfrastructureProviders(env)
  return new ArchitectureQaEngine({
    retriever,
    generationProvider,
  })
}

export async function handleQaRequest(
  request: Request,
  engineOverride?: ArchitectureQaEngine,
  rateLimiterOverride?: RateLimiter,
  authOverride?: AuthContext | null
): Promise<Response> {
  const obs = createResponseAnnotator(request, '/api/qa')

  // 1. Resolve Cloudflare environment
  let env: CloudflareEnv | undefined
  try {
    env = await resolveCloudflareEnv()
  } catch {
    // Non-fatal; env will be undefined
  }

  // 1.5. Server-side authentication enforcement (Phase 11.7)
  if (!engineOverride || authOverride !== undefined || request.headers.has('authorization') || request.headers.has('cookie')) {
    const authResult = await authenticateRequest(request, env, authOverride)
    if (authResult instanceof Response) {
      const isInfraError = authResult.status === 500
      return obs.annotate(authResult, {
        error: {
          code: isInfraError ? 'AUTH_INFRASTRUCTURE_ERROR' : 'UNAUTHORIZED',
          message: isInfraError
            ? 'Authentication service temporarily unavailable.'
            : 'Authentication required. Please sign in with Google.',
        },
      })
    }
  }

  // 2. Proactive rate limiting check (before body parsing & compute)
  const limiter = resolveRateLimiter(env, rateLimiterOverride)
  const rateLimitDecision = await limiter.check(request, RATE_LIMIT_CONFIGS.qa)

  if (!rateLimitDecision.allowed) {
    const errorResponse = createRateLimitErrorResponse(rateLimitDecision)
    return obs.annotate(errorResponse, {
      error: {
        code: 'RATE_LIMITED',
        message: `Rate limit exceeded. Retry after ${rateLimitDecision.retryAfterSeconds}s`,
      },
    })
  }

  // 3. Bounded body consumption & JSON parsing (100 KB limit)
  const bodyResult = await readBoundedJsonBody(request)
  if (!bodyResult.success) {
    const status = bodyResult.response.status
    const annotated = applyRateLimitHeaders(bodyResult.response, rateLimitDecision)
    return obs.annotate(annotated, {
      error: {
        code: 'INVALID_INPUT',
        message: `Request body rejected with HTTP ${status}`,
      },
    })
  }
  const body = bodyResult.data

  // 4. Validate request payload against canonical schema
  const validation = qaRequestSchema.safeParse(body)
  if (!validation.success) {
    const details = validation.error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
      code: i.code,
    }))

    const errRes = applyRateLimitHeaders(
      Response.json(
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
      ),
      rateLimitDecision
    )

    return obs.annotate(errRes, {
      error: {
        code: 'INVALID_INPUT',
        message: 'Invalid architecture Q&A request payload.',
      },
    })
  }

  const requestData = validation.data as QaRequest

  // 5. Verify selected component existence if an ID was specified
  if (requestData.selectedComponentId) {
    const componentExists = requestData.architecture.components.some(
      (c) => c.id === requestData.selectedComponentId
    )
    if (!componentExists) {
      const notFoundRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(notFoundRes, {
        error: {
          code: 'RESOURCE_NOT_FOUND',
          message: `Component "${requestData.selectedComponentId}" was not found in the provided architecture.`,
        },
      })
    }
  }

  // Check for client cancellation before initializing downstream services
  if (request.signal?.aborted) {
    const abortRes = applyRateLimitHeaders(
      Response.json(
        {
          success: false,
          error: {
            code: 'REQUEST_ABORTED',
            message: 'Client cancelled the request.',
            statusCode: 499,
          },
        },
        {
          status: 499,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
      rateLimitDecision
    )

    return obs.annotate(abortRes, {
      error: {
        code: 'REQUEST_ABORTED',
        message: 'Client cancelled the request.',
      },
    })
  }

  // 6. Resolve Cloudflare environment and instantiate Q&A engine
  let engine: ArchitectureQaEngine
  if (engineOverride) {
    engine = engineOverride
  } else {
    try {
      engine = createProductionQaEngine(env)
    } catch (err) {
      if (err instanceof GenerationProviderError) {
        const statusCode =
          err.code === 'RATE_LIMITED' ||
          err.code === 'UPSTREAM_RATE_LIMITED' ||
          err.code === 'QUOTA_EXHAUSTED'
            ? 429
            : 503

        const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
        if (err.retryAfterSeconds !== undefined && err.retryAfterSeconds > 0) {
          headers['Retry-After'] = String(err.retryAfterSeconds)
        }

        const errRes = applyRateLimitHeaders(
          Response.json(
            {
              success: false,
              error: {
                code: err.code,
                message: err.message,
                statusCode,
                retryAfterSeconds: err.retryAfterSeconds,
                resetEpochSeconds: err.resetEpochSeconds,
              },
            },
            {
              status: statusCode,
              headers,
            }
          ),
          rateLimitDecision
        )

        return obs.annotate(errRes, {
          error: {
            code: err.code,
            message: err.message,
            dependency: classifyDependency(err),
          },
        })
      }

      const internalRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(internalRes, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to initialize architecture Q&A service.',
          dependency: 'runtime',
        },
      })
    }
  }

  // 7. Execute Q&A reasoning pipeline
  let capturedUsage: GenerationUsage | undefined
  let capturedTelemetry: EmbeddingTelemetry | undefined
  try {
    if (request.signal?.aborted) {
      const abortErr = new Error('Client cancelled the request.')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    const result = await engine.answer(requestData, {
      signal: request.signal,
      onUsage: (usage) => {
        capturedUsage = usage
      },
      onTelemetry: (telemetry) => {
        capturedTelemetry = telemetry
      },
    })

    const successRes = applyRateLimitHeaders(
      Response.json(
        {
          success: true,
          data: result,
        },
        {
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
        }
      ),
      rateLimitDecision
    )

    return obs.annotate(successRes, {
      usage: capturedUsage,
      estimatedEmbeddingTokens: capturedTelemetry?.estimatedEmbeddingTokens,
      embeddingCategory: capturedTelemetry?.embeddingCategory,
    })
  } catch (err) {
    if (request.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      const abortRes = applyRateLimitHeaders(
        Response.json(
          {
            success: false,
            error: {
              code: 'REQUEST_ABORTED',
              message: 'Client cancelled the request.',
              statusCode: 499,
            },
          },
          {
            status: 499,
            headers: { 'Cache-Control': 'no-store' },
          }
        ),
        rateLimitDecision
      )

      return obs.annotate(abortRes, {
        error: {
          code: 'REQUEST_ABORTED',
          message: 'Client cancelled the request.',
        },
      })
    }

    if (err instanceof ComponentNotFoundError) {
      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: 'RESOURCE_NOT_FOUND',
          message: err.message,
        },
      })
    }

    if (err instanceof GenerationProviderError) {
      const statusCode =
        err.code === 'RATE_LIMITED' ||
        err.code === 'UPSTREAM_RATE_LIMITED' ||
        err.code === 'QUOTA_EXHAUSTED'
          ? 429
          : 503

      const headers: Record<string, string> = { 'Cache-Control': 'no-store' }
      if (err.retryAfterSeconds !== undefined && err.retryAfterSeconds > 0) {
        headers['Retry-After'] = String(err.retryAfterSeconds)
      }

      const errRes = applyRateLimitHeaders(
        Response.json(
          {
            success: false,
            error: {
              code: err.code,
              message: err.message,
              statusCode,
              retryAfterSeconds: err.retryAfterSeconds,
              resetEpochSeconds: err.resetEpochSeconds,
            },
          },
          {
            status: statusCode,
            headers,
          }
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: err.code,
          message: err.message,
          dependency: classifyDependency(err),
        },
        usage: capturedUsage,
        estimatedEmbeddingTokens: capturedTelemetry?.estimatedEmbeddingTokens,
        embeddingCategory: capturedTelemetry?.embeddingCategory,
      })
    }

    if (err instanceof PromptContextOverflowError) {
      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: 'INVALID_INPUT',
          message: err.message,
        },
      })
    }

    if (err instanceof GenerationParsingError) {
      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: 'INTERNAL_ERROR',
          message: err.message,
          dependency: 'workers-ai',
        },
      })
    }

    if (err instanceof ArchitectureValidationError) {
      if (err.stage === 'output') {
        const errRes = applyRateLimitHeaders(
          Response.json(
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
          ),
          rateLimitDecision
        )

        return obs.annotate(errRes, {
          error: {
            code: 'INTERNAL_ERROR',
            message: err.message,
            dependency: 'workers-ai',
          },
        })
      }

      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: 'INVALID_INPUT',
          message: err.message,
        },
      })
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
      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: err.code,
          message: err.message,
          dependency: classifyDependency(err),
        },
      })
    }

    const fatalRes = applyRateLimitHeaders(
      Response.json(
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
      ),
      rateLimitDecision
    )

    return obs.annotate(fatalRes, {
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
        dependency: 'runtime',
      },
    })
  }
}
