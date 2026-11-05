/**
 * Arca Architecture-Aware Q&A Service (Phase 9)
 *
 * Orchestrates grounded, conversational architectural reasoning:
 * - Validates question, architecture, and selected component invariants.
 * - Executes focused semantic retrieval against authoritative knowledge corpus.
 * - Synthesizes context-bounded prompts combining requirements, topology, history, and evidence.
 * - Invokes Workers AI generation provider with strict grounding and anti-hallucination rules.
 * - Resolves authentic citations against verified D1 records, rejecting fabricated citations.
 * - Formulates validated QaResponse payloads matching the canonical API contract.
 */

import type { QaRequest, QaResponse } from '../contracts/qa.ts'
import type { ArchitectureComponent } from '../domain/architecture.ts'
import type { Citation } from '../domain/citation.ts'
import type { QaMessage } from '../domain/qa.ts'
import type { SemanticRetriever } from '../retrieval/retriever.ts'
import type { RetrievalResult } from '../retrieval/types.ts'
import {
  EmbeddingGenerationError,
  HydrationError,
  VectorSearchError,
} from '../retrieval/types.ts'
import { citationSchema } from '../validation/citation.ts'
import { qaRequestSchema, qaResponseSchema } from '../validation/contracts.ts'
import { parseGenerationJson } from './parser.ts'
import { buildQaPrompt, buildQaRetrievalQuery } from './qa-prompt.ts'
import type { GenerationProvider, GenerationUsage, EmbeddingTelemetry } from './types.ts'
import {
  ArchitectureValidationError,
  ComponentNotFoundError,
  GenerationError,
  GenerationProviderError,
} from './types.ts'

export interface ArchitectureQaEngineDependencies {
  readonly retriever: SemanticRetriever
  readonly generationProvider: GenerationProvider
}

/**
 * Core engine orchestrating architecture-aware Q&A.
 */
export class ArchitectureQaEngine {
  private readonly retriever: SemanticRetriever
  private readonly generationProvider: GenerationProvider

  constructor(deps: ArchitectureQaEngineDependencies) {
    this.retriever = deps.retriever
    this.generationProvider = deps.generationProvider
  }

  /**
   * Evaluates an architecture-aware question and generates a grounded technical answer.
   */
  async answer(
    request: QaRequest,
    options?: {
      signal?: AbortSignal
      onUsage?: (usage: GenerationUsage) => void
      onTelemetry?: (telemetry: EmbeddingTelemetry) => void
    }
  ): Promise<QaResponse> {
    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 1. Validate request payload against canonical Zod schema
    const requestValidation = qaRequestSchema.safeParse(request)
    if (!requestValidation.success) {
      const details = requestValidation.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
      throw new ArchitectureValidationError('Invalid architecture Q&A request.', details)
    }

    const { question, architecture, selectedComponentId, conversationHistory } =
      requestValidation.data

    // 2. Validate selected component existence if an ID was supplied
    let selectedComponent: ArchitectureComponent | null = null
    if (selectedComponentId) {
      const found = architecture.components.find((c) => c.id === selectedComponentId)
      if (!found) {
        throw new ComponentNotFoundError(selectedComponentId)
      }
      selectedComponent = found
    }

    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 3. Construct focused semantic retrieval query
    const queryText = buildQaRetrievalQuery(question, architecture, selectedComponent)
    let retrievalResult: RetrievalResult

    try {
      retrievalResult = await this.retriever.retrieve({
        query: queryText,
        topK: 5,
        minScore: 0.45,
      })
      if (retrievalResult.estimatedQueryEmbeddingTokens !== undefined) {
        options?.onTelemetry?.({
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
          `Semantic retrieval for architecture Q&A failed: ${err.message}`,
          'SERVICE_UNAVAILABLE'
        )
      }
      throw new GenerationError(
        `Unexpected failure during Q&A retrieval: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 4. Construct grounded system and user prompt
    const prompt = buildQaPrompt({
      question,
      architecture,
      selectedComponent,
      conversationHistory,
      retrievalResult,
    })

    // 5. Invoke Workers AI generation provider
    const rawOutput = await this.generationProvider.generate(prompt, {
      temperature: 0.2,
      maxTokens: 2048,
      signal: options?.signal,
      onUsage: options?.onUsage,
    })

    // 6. Defensive parsing of model response
    const trimmedRaw = rawOutput?.trim() ?? ''
    if (!trimmedRaw) {
      throw new GenerationError('Workers AI returned an empty response.')
    }

    let answerText = ''
    const candidateCitedIds: string[] = []
    const candidateReferencedIds: string[] = []

    try {
      const parsed = parseGenerationJson(rawOutput)
      if (typeof parsed.answer === 'string' && parsed.answer.trim().length > 0) {
        answerText = parsed.answer.trim()
        const textCiteMatches = answerText.matchAll(/\[CITE:([^\]]+)\]/g)
        for (const m of textCiteMatches) {
          if (m[1]?.trim()) {
            candidateCitedIds.push(m[1].trim())
          }
        }
      } else if (typeof parsed.explanation === 'string' && parsed.explanation.trim().length > 0) {
        // Tolerant to standard explanation field naming
        answerText = parsed.explanation.trim()
      }

      if (Array.isArray(parsed.citedIds)) {
        for (const id of parsed.citedIds) {
          if (typeof id === 'string' && id.trim()) {
            candidateCitedIds.push(id.trim())
          }
        }
      }

      if (Array.isArray(parsed.referencedComponentIds)) {
        for (const id of parsed.referencedComponentIds) {
          if (typeof id === 'string' && id.trim()) {
            candidateReferencedIds.push(id.trim())
          }
        }
      }
    } catch (parseErr) {
      // If the model intended to produce JSON (starts with { or ```json), treat as malformed JSON failure
      if (trimmedRaw.startsWith('{') || trimmedRaw.startsWith('```json')) {
        throw new GenerationError(
          `Workers AI returned a malformed or truncated JSON response: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        )
      }

      // Fallback: If model emitted markdown text directly, strip code fences if present
      const cleaned = rawOutput
        .replace(/^```(?:markdown|md)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim()

      if (cleaned.length < 10) {
        throw new GenerationError('Workers AI returned an empty or insufficient response.')
      }

      answerText = cleaned

      // Extract [CITE:xyz] tags
      const citeMatches = answerText.matchAll(/\[CITE:([^\]]+)\]/g)
      for (const m of citeMatches) {
        if (m[1]?.trim()) {
          candidateCitedIds.push(m[1].trim())
        }
      }

      // Check which component IDs or names are explicitly mentioned in the text
      for (const comp of architecture.components) {
        if (answerText.includes(comp.id) || (comp.name.length >= 3 && answerText.includes(comp.name))) {
          candidateReferencedIds.push(comp.id)
        }
      }
    }

    if (!answerText || answerText.trim().length < 5) {
      throw new GenerationError('Workers AI returned an empty or insufficient answer.')
    }

    // 7. Authoritative Citation Resolution with Provenance (Subphase 9.2 & 9.3):
    // Index authentic citations from active retrieval and architecture snapshot by both id and chunkId
    const authoritativeCitationMap = new Map<string, Citation>()

    for (const cite of architecture.citations ?? []) {
      if (cite?.id && citationSchema.safeParse(cite).success) {
        const tagged: Citation = {
          ...cite,
          metadata: {
            ...(cite.metadata ?? {}),
            provenance: 'architecture',
          },
        }
        authoritativeCitationMap.set(tagged.id, tagged)
        if (tagged.chunkId) {
          authoritativeCitationMap.set(tagged.chunkId, tagged)
        }
      }
    }

    for (const cite of retrievalResult.citations ?? []) {
      if (cite?.id && citationSchema.safeParse(cite).success) {
        const tagged: Citation = {
          ...cite,
          metadata: {
            ...(cite.metadata ?? {}),
            provenance: 'retrieved',
          },
        }
        authoritativeCitationMap.set(tagged.id, tagged)
        if (tagged.chunkId) {
          authoritativeCitationMap.set(tagged.chunkId, tagged)
        }
      }
    }

    // Filter candidate citation IDs: discard unverified citation IDs
    const resolvedCitationMap = new Map<string, Citation>()
    for (const citeId of candidateCitedIds) {
      const match = authoritativeCitationMap.get(citeId)
      if (match) {
        resolvedCitationMap.set(match.id, match)
      }
    }

    // Strip in-text [CITE:xyz] tags for citation IDs that are NOT in the authoritative map
    const sanitizedAnswerText = answerText.replace(/\[CITE:([^\]]+)\]/g, (match, rawId) => {
      const trimmedId = String(rawId).trim()
      const matchCite = authoritativeCitationMap.get(trimmedId)
      if (matchCite) {
        return `[CITE:${matchCite.id}]`
      }
      return ''
    })

    const finalCitations: Citation[] = Array.from(resolvedCitationMap.values())

    // 8. Validate and filter referenced component IDs
    const validComponentIdSet = new Set(architecture.components.map((c) => c.id))
    const finalReferencedComponentIds = Array.from(
      new Set(
        candidateReferencedIds.filter((id) => validComponentIdSet.has(id))
      )
    )

    // 9. Construct canonical QaMessage and QaResponse
    const now = Date.now()
    const assistantMessage: QaMessage = {
      id: `msg-${now}-${Math.random().toString(36).substring(2, 7)}`,
      role: 'assistant',
      content: sanitizedAnswerText,
      createdAt: now,
      citationIds: finalCitations.map((c) => c.id),
      referencedComponentIds: finalReferencedComponentIds,
    }

    const payload: QaResponse = {
      answer: sanitizedAnswerText,
      message: assistantMessage,
      citations: finalCitations,
      referencedComponentIds: finalReferencedComponentIds,
    }

    // 10. Final validation against canonical response schema
    const responseValidation = qaResponseSchema.safeParse(payload)
    if (!responseValidation.success) {
      const details = responseValidation.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
      throw new ArchitectureValidationError(
        'Generated Q&A response violated response schema.',
        details,
        'output'
      )
    }

    return responseValidation.data
  }
}
