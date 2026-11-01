/**
 * Architecture Generation Request Handler (Phase 6 / Phase 11.1 / Phase 11.2 / Phase 11.3)
 *
 * Implements the edge handler logic for POST /api/architecture/generate,
 * supporting generator injection for deterministic unit testing, error mapping verification,
 * structured observability (request correlation, latency measurement, Server-Timing),
 * and proactive rate limiting to protect expensive Workers AI / Vectorize / D1 resources.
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
import { classifyDependency, createResponseAnnotator } from '../../logger.ts'
import {
  applyRateLimitHeaders,
  createRateLimitErrorResponse,
  RATE_LIMIT_CONFIGS,
  resolveRateLimiter,
  type RateLimiter,
} from '../../rate-limiter.ts'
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
  generatorOverride?: ArchitectureGenerator,
  rateLimiterOverride?: RateLimiter
): Promise<Response> {
  const obs = createResponseAnnotator(request, '/api/architecture/generate')

  // 1. Resolve Cloudflare environment
  let env: CloudflareEnv | undefined
  try {
    env = await resolveCloudflareEnv()
  } catch {
    // Non-fatal; env will be undefined
  }

  // 2. Proactive rate limiting check (before body parsing & expensive compute)
  const limiter = resolveRateLimiter(env, rateLimiterOverride)
  const rateLimitDecision = await limiter.check(request, RATE_LIMIT_CONFIGS.architectureGenerate)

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
  const bodyResult = await readBoundedJsonBody(request, MAX_REQUEST_BODY_BYTES)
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

  // 4. Validate request payload against canonical Zod schema
  const validation = generateArchitectureRequestSchema.safeParse(body)
  if (!validation.success) {
    const details = validation.error.issues.map((i) => ({
      field: i.path.join('.'),
      message: i.message,
      code: i.code,
    }))

    const errorRes = applyRateLimitHeaders(
      Response.json(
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
      ),
      rateLimitDecision
    )

    return obs.annotate(errorRes, {
      error: {
        code: 'INVALID_INPUT',
        message: 'Invalid architecture generation request payload.',
      },
    })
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

  // 5. Initialize generator with runtime Cloudflare bindings or test override
  let generator: ArchitectureGenerator
  if (generatorOverride) {
    generator = generatorOverride
  } else {
    try {
      generator = createProductionGenerator(env)
    } catch (err) {
      if (err instanceof GenerationProviderError) {
        const statusCode = err.code === 'RATE_LIMITED' ? 429 : 503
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

      const internalRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(internalRes, {
        error: {
          code: 'INTERNAL_ERROR',
          message: 'Failed to initialize architecture generation service.',
          dependency: 'runtime',
        },
      })
    }
  }

  // 6. Execute generation pipeline
  try {
    if (request.signal?.aborted) {
      const abortErr = new Error('Client cancelled the request.')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    const result = await generator.generate(
      validation.data as GenerateArchitectureRequest,
      { signal: request.signal }
    )

    const successResponse = applyRateLimitHeaders(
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

    return obs.annotate(successResponse)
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

    if (
      err instanceof ArchitectureIntegrityError ||
      err instanceof ArchitectureGroundingError
    ) {
      const errRes = applyRateLimitHeaders(
        Response.json(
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
        ),
        rateLimitDecision
      )

      return obs.annotate(errRes, {
        error: {
          code: 'INTERNAL_ERROR',
          message: err.message,
          dependency: 'runtime',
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

    if (err instanceof GenerationProviderError) {
      const statusCode = err.code === 'RATE_LIMITED' ? 429 : 503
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
            message: 'An unexpected error occurred during architecture generation.',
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
