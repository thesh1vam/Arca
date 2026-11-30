/**
 * Arca Architecture Generator Orchestrator (Phase 6)
 *
 * Coordinates end-to-end architecture synthesis:
 * Validated requirements → semantic retrieval → grounded prompt → Workers AI →
 * structured JSON parsing → schema validation → semantic integrity checks → validated architecture.
 */

import type {
  GenerateArchitectureRequest,
  GenerateArchitectureResponse,
} from '../contracts/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import type { SemanticRetriever } from '../retrieval/retriever.ts'
import type { RetrievalResult } from '../retrieval/types.ts'
import {
  EmbeddingGenerationError,
  HydrationError,
  VectorSearchError,
} from '../retrieval/types.ts'
import { architectureSchema } from '../validation/architecture.ts'
import { generateArchitectureRequestSchema } from '../validation/contracts.ts'
import { verifyArchitectureIntegrity } from './integrity.ts'
import { parseGenerationJson } from './parser.ts'
import {
  buildArchitecturePrompt,
  buildGenerationCorrectionPrompt,
  buildSelfConnectionCorrectionPrompt,
} from './prompt.ts'
import type { GenerationProvider, GenerationUsage, EmbeddingTelemetry } from './types.ts'
import {
  ArchitectureGroundingError,
  ArchitectureValidationError,
  GenerationError,
  GenerationParsingError,
  GenerationProviderError,
} from './types.ts'

export interface ArchitectureGeneratorDependencies {
  readonly retriever: SemanticRetriever
  readonly generationProvider: GenerationProvider
}

/**
 * Builds a natural-language search query string from structured requirements
 * to retrieve relevant distributed systems grounding literature.
 */
export function buildRetrievalQueryFromRequirements(requirements: Requirements): string {
  const parts: string[] = []

  if (requirements.systemName?.trim()) {
    parts.push(requirements.systemName.trim())
  }
  if (requirements.description?.trim()) {
    parts.push(requirements.description.trim())
  }

  const functionalSummaries = requirements.functionalRequirements
    ?.slice(0, 3)
    .map((r) => r.description.trim())
    .filter(Boolean)
  if (functionalSummaries && functionalSummaries.length > 0) {
    parts.push(functionalSummaries.join('; '))
  }

  const nonFunctionalSummaries = requirements.nonFunctionalRequirements
    ?.slice(0, 3)
    .map((r) => `${r.category}: ${r.description.trim()}`)
    .filter(Boolean)
  if (nonFunctionalSummaries && nonFunctionalSummaries.length > 0) {
    parts.push(nonFunctionalSummaries.join('; '))
  }

  const rawQuery = parts.join(' - ')
  // Ensure query respects Phase 5's max 2000 chars limit
  return rawQuery.length > 1950 ? rawQuery.slice(0, 1950) : rawQuery
}

/**
 * Primary architecture generation pipeline service.
 */
export class ArchitectureGenerator {
  private readonly retriever: SemanticRetriever
  private readonly generationProvider: GenerationProvider

  constructor(deps: ArchitectureGeneratorDependencies) {
    this.retriever = deps.retriever
    this.generationProvider = deps.generationProvider
  }

  private normalizeCandidateArchitecture(
    parsedJson: Record<string, unknown>,
    requirements: Requirements
  ): Record<string, unknown> {
    const VALID_RISK_CATEGORIES = new Set([
      'bottleneck',
      'failure-mode',
      'single-point-of-failure',
      'data-loss',
      'latency',
      'scalability',
      'security',
      'consistency',
      'other',
    ])

    return {
      ...parsedJson,
      id:
        typeof parsedJson.id === 'string' && parsedJson.id.trim()
          ? parsedJson.id.trim()
          : `arch-${requirements.id}`,
      name:
        typeof parsedJson.name === 'string' && parsedJson.name.trim()
          ? parsedJson.name.trim()
          : typeof parsedJson.title === 'string' && parsedJson.title.trim()
            ? parsedJson.title.trim()
            : requirements.systemName,
      requirements, // Echoes validated user requirements
      citations: Array.isArray(parsedJson.citations) ? parsedJson.citations : [],
      createdAt: typeof parsedJson.createdAt === 'number' ? parsedJson.createdAt : Date.now(),
      version: typeof parsedJson.version === 'string' ? parsedJson.version : '1.0.0',
      risks: Array.isArray(parsedJson.risks)
        ? (parsedJson.risks as Array<Record<string, unknown>>).map((r) =>
            r && typeof r === 'object'
              ? {
                  ...r,
                  category:
                    typeof r.category === 'string' && VALID_RISK_CATEGORIES.has(r.category)
                      ? r.category
                      : 'other',
                }
              : r
          )
        : [],
    }
  }

  /**
   * Executes the end-to-end architecture generation pipeline.
   * Includes controlled, bounded recovery (max 1 retry) if the model produces self-connections.
   */
  async generate(
    request: GenerateArchitectureRequest,
    executionOptions?: {
      signal?: AbortSignal
      onUsage?: (usage: GenerationUsage) => void
      onTelemetry?: (telemetry: EmbeddingTelemetry) => void
    }
  ): Promise<GenerateArchitectureResponse> {
    if (executionOptions?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 1. Validate request payload against canonical request contract
    const requestValidation = generateArchitectureRequestSchema.safeParse(request)
    if (!requestValidation.success) {
      const details = requestValidation.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
      throw new ArchitectureValidationError('Invalid architecture generation request.', details)
    }

    const { requirements, options } = requestValidation.data

    if (executionOptions?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 2. Semantic Retrieval from Phase 5 Knowledge Base
    let retrievalResult: RetrievalResult
    const queryText = buildRetrievalQueryFromRequirements(requirements)

    try {
      retrievalResult = await this.retriever.retrieve({
        query: queryText,
        topK: 5,
        minScore: 0.5,
      })
      if (retrievalResult.estimatedQueryEmbeddingTokens !== undefined) {
        executionOptions?.onTelemetry?.({
          estimatedEmbeddingTokens: retrievalResult.estimatedQueryEmbeddingTokens,
          embeddingCategory: 'query',
        })
      }
    } catch (err) {
      if (err instanceof GenerationProviderError) {
        throw err
      }
      if (
        err instanceof VectorSearchError ||
        err instanceof HydrationError ||
        err instanceof EmbeddingGenerationError
      ) {
        throw new GenerationProviderError(
          `Semantic retrieval failed: ${err.message}`,
          'SERVICE_UNAVAILABLE'
        )
      }
      throw new GenerationError(
        `Unexpected failure during semantic retrieval: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    // 3. Construct Grounded Prompt
    const basePrompt = buildArchitecturePrompt(requirements, retrievalResult, options)

    // 4. Generate with controlled recovery (bounded to at most 1 recovery attempt)
    let currentPrompt = basePrompt
    const MAX_ATTEMPTS = 2

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (executionOptions?.signal?.aborted) {
        const abortErr = new Error('This operation was aborted')
        abortErr.name = 'AbortError'
        throw abortErr
      }

      const rawOutput = await this.generationProvider.generate(currentPrompt, {
        signal: executionOptions?.signal,
        onUsage: executionOptions?.onUsage,
      })

      try {
        // 5. Defensively Parse Output JSON
        const parsedJson = parseGenerationJson(rawOutput)
        const candidateArchitecture = this.normalizeCandidateArchitecture(
          parsedJson,
          requirements
        )

        // 6. Schema Validation with Zod architectureSchema
        const schemaValidation = architectureSchema.safeParse(candidateArchitecture)
        if (!schemaValidation.success) {
          const details = schemaValidation.error.issues.map((i) => ({
            field: i.path.join('.'),
            message: i.message,
            code: i.code,
          }))
          throw new ArchitectureValidationError(
            'Generated architecture violated canonical schema constraints.',
            details,
            'output'
          )
        }

        // Check for self-connections
        const selfConnections = (schemaValidation.data.connections ?? [])
          .filter((conn) => conn.sourceComponentId === conn.targetComponentId)
          .map((conn) => ({
            id: conn.id,
            componentId: conn.sourceComponentId,
          }))

        if (selfConnections.length > 0 && attempt === 0) {
          if (executionOptions?.signal?.aborted) {
            const abortErr = new Error('This operation was aborted')
            abortErr.name = 'AbortError'
            throw abortErr
          }
          // Attempt bounded corrective recovery with directive identifying invalid connections and violated constraint
          currentPrompt = buildSelfConnectionCorrectionPrompt(basePrompt, selfConnections)
          continue
        }

        // 7. Cross-Field Semantic Integrity & Citation Grounding Verification
        // If self-connections persist on the recovery attempt (attempt === 1), verifyArchitectureIntegrity
        // will throw the canonical ArchitectureIntegrityError.
        const { architecture, resolvedCitations } = verifyArchitectureIntegrity(
          schemaValidation.data,
          requirements,
          retrievalResult.citations
        )

        // 8. Return Validated Generation Response
        return {
          architecture,
          citations: resolvedCitations,
        }
      } catch (err) {
        if (
          executionOptions?.signal?.aborted ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          const abortErr = new Error('This operation was aborted')
          abortErr.name = 'AbortError'
          throw abortErr
        }

        const isRecoverable =
          attempt === 0 &&
          (err instanceof GenerationParsingError ||
            (err instanceof ArchitectureValidationError && err.stage === 'output') ||
            err instanceof ArchitectureGroundingError)

        if (isRecoverable) {
          const errorReason =
            err instanceof ArchitectureValidationError && err.details && err.details.length > 0
              ? `${err.message} Issues: ${err.details.map((d) => `${d.field ? `${d.field}: ` : ''}${d.message}`).join(', ')}`
              : err instanceof Error
                ? err.message
                : String(err)

          currentPrompt = buildGenerationCorrectionPrompt(basePrompt, errorReason)
          continue
        }

        throw err
      }
    }

    throw new GenerationError('Architecture generation terminated unexpectedly without a result.')
  }
}
