/**
 * Arca Component Explainer Service (Phase 8)
 *
 * Orchestrates grounded, architecture-aware explanations for selected components:
 * - Reuses existing validated architecture context when complete (avoiding redundant LLM calls).
 * - Executes focused semantic retrieval against authoritative knowledge when deep inquiry is needed.
 * - Enforces authentic citation resolution against verified D1 metadata, rejecting fabricated citations.
 * - Formulates objective trade-off and alternative comparisons.
 */

import type {
  ComponentExplanationFocus,
  ExplainComponentRequest,
  ExplainComponentResponse,
} from '../contracts/explain.ts'
import type { Architecture, ArchitectureComponent } from '../domain/architecture.ts'
import type { Citation } from '../domain/citation.ts'
import type { SemanticRetriever } from '../retrieval/retriever.ts'
import type { RetrievalResult } from '../retrieval/types.ts'
import {
  EmbeddingGenerationError,
  HydrationError,
  VectorSearchError,
} from '../retrieval/types.ts'
import { citationSchema } from '../validation/citation.ts'
import {
  explainComponentRequestSchema,
  explainComponentResponseSchema,
} from '../validation/contracts.ts'
import {
  buildExplanationPrompt,
  buildRetrievalQueryForComponent,
} from './explain-prompt.ts'
import { parseGenerationJson } from './parser.ts'
import type { GenerationProvider, GenerationUsage, EmbeddingTelemetry } from './types.ts'
import {
  ArchitectureValidationError,
  ComponentNotFoundError,
  GenerationError,
  GenerationProviderError,
} from './types.ts'

export interface ComponentExplainerDependencies {
  readonly retriever: SemanticRetriever
  readonly generationProvider: GenerationProvider
}

export interface ExplainExecutionOptions {
  /** If true, bypasses architecture context reuse and forces live retrieval + LLM synthesis */
  readonly forceGeneration?: boolean
  readonly signal?: AbortSignal
  readonly onUsage?: (usage: GenerationUsage) => void
  readonly onTelemetry?: (telemetry: EmbeddingTelemetry) => void
}

/**
 * Validates runtime completeness of component explanation markdown.
 * Enforces presence of all four required sections:
 * 1. Purpose & Fit
 * 2. Architectural Integration
 * 3. Evaluated Alternatives
 * 4. Key Trade-offs & Failure Modes
 *
 * Each section must have a recognized heading and substantive non-empty content
 * (>= 20 clean characters, excluding markdown markup and citation tags).
 */
export function validateExplanationCompleteness(explanationText: string): void {
  if (!explanationText || typeof explanationText !== 'string' || !explanationText.trim()) {
    throw new ArchitectureValidationError(
      'Component explanation is incomplete: empty response.',
      [{ field: 'explanation', message: 'Explanation content is empty.', code: 'empty_explanation' }],
      'output'
    )
  }

  // Match all markdown headings (lines starting with 1 to 4 '#' followed by whitespace)
  const headingRegex = /^(#{1,4})\s+(.+)$/gm
  const sections: { title: string; content: string }[] = []
  let lastHeading: { title: string; index: number } | null = null
  let match: RegExpExecArray | null

  while ((match = headingRegex.exec(explanationText)) !== null) {
    if (lastHeading) {
      const sectionContent = explanationText.slice(lastHeading.index, match.index)
      sections.push({
        title: lastHeading.title,
        content: sectionContent,
      })
    }
    const headingEnd = match.index + match[0].length
    lastHeading = {
      title: match[2]?.trim() ?? '',
      index: headingEnd,
    }
  }

  if (lastHeading) {
    const sectionContent = explanationText.slice(lastHeading.index)
    sections.push({
      title: lastHeading.title,
      content: sectionContent,
    })
  }

  if (sections.length === 0) {
    throw new ArchitectureValidationError(
      'Component explanation is incomplete: no structured markdown section headings found.',
      [{ field: 'explanation', message: 'Explanation lacks required markdown section headings.', code: 'missing_headings' }],
      'output'
    )
  }

  const isSubstantive = (text: string): boolean => {
    const clean = text
      .replace(/\[CITE:[^\]]+\]/g, '')
      .replace(/[#*`_>~=\-[\]()]/g, ' ')
      .replace(/\s+/g, '')
    return clean.length >= 20
  }

  // Determine section types with strict conflict detection
  type SectionType =
    | 'purpose'
    | 'integration'
    | 'alternatives'
    | 'tradeoffs_and_failures'
    | 'tradeoffs'
    | 'failures'
    | 'other'

  const classifyHeading = (rawTitle: string): SectionType => {
    const title = rawTitle.replace(/[*_`]/g, '').trim().toLowerCase()

    const hasPurposeKw =
      title.includes('purpose') || (title.includes('role') && title.includes('fit'))
    const hasIntegrationKw = title.includes('integration') || title.includes('topology')
    const hasAlternativesKw = title.includes('alternative')
    const hasTradeoffsKw =
      title.includes('trade-off') || title.includes('tradeoff') || title.includes('trade off')
    const hasFailuresKw =
      title.includes('failure') ||
      title.includes('risk') ||
      title.includes('operational') ||
      title.includes('mitigation')

    // Misleading heading check: a heading cannot combine mutually exclusive sections
    const distinctCategoriesPresent = [
      hasPurposeKw,
      hasIntegrationKw,
      hasAlternativesKw,
      hasTradeoffsKw && !hasFailuresKw,
    ].filter(Boolean).length

    if (distinctCategoriesPresent > 1) {
      // Misleading conflated heading
      return 'other'
    }

    if (hasTradeoffsKw && hasFailuresKw) {
      if (hasPurposeKw || hasIntegrationKw || hasAlternativesKw) {
        return 'other'
      }
      return 'tradeoffs_and_failures'
    }

    if (hasPurposeKw) return 'purpose'
    if (hasIntegrationKw) return 'integration'
    if (hasAlternativesKw) return 'alternatives'
    if (hasTradeoffsKw) return 'tradeoffs'
    if (hasFailuresKw) return 'failures'

    return 'other'
  }

  // Track unique section indices fulfilling each requirement
  let purposeIdx: number | null = null
  let integrationIdx: number | null = null
  let alternativesIdx: number | null = null
  let combinedTradeoffsFailuresIdx: number | null = null
  let separateTradeoffsIdx: number | null = null
  let separateFailuresIdx: number | null = null

  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i]
    if (!isSubstantive(sec.content)) {
      continue
    }

    const type = classifyHeading(sec.title)

    if (type === 'purpose' && purposeIdx === null) {
      purposeIdx = i
    } else if (type === 'integration' && integrationIdx === null) {
      integrationIdx = i
    } else if (type === 'alternatives' && alternativesIdx === null) {
      alternativesIdx = i
    } else if (type === 'tradeoffs_and_failures' && combinedTradeoffsFailuresIdx === null) {
      combinedTradeoffsFailuresIdx = i
    } else if (type === 'tradeoffs' && separateTradeoffsIdx === null) {
      separateTradeoffsIdx = i
    } else if (type === 'failures' && separateFailuresIdx === null) {
      separateFailuresIdx = i
    }
  }

  const hasPurpose = purposeIdx !== null
  const hasIntegration = integrationIdx !== null
  const hasAlternatives = alternativesIdx !== null
  const hasTradeoffsAndFailures =
    combinedTradeoffsFailuresIdx !== null ||
    (separateTradeoffsIdx !== null && separateFailuresIdx !== null && separateTradeoffsIdx !== separateFailuresIdx)

  const missingSections: string[] = []
  if (!hasPurpose) {
    missingSections.push('Purpose & Fit')
  }
  if (!hasIntegration) {
    missingSections.push('Architectural Integration')
  }
  if (!hasAlternatives) {
    missingSections.push('Evaluated Alternatives')
  }
  if (!hasTradeoffsAndFailures) {
    missingSections.push('Key Trade-offs & Failure Modes')
  }

  if (missingSections.length > 0) {
    throw new ArchitectureValidationError(
      `Component explanation is incomplete: missing required sections or substantive content (${missingSections.join(', ')}).`,
      missingSections.map((sec) => ({
        field: 'explanation',
        message: `Missing or incomplete required section: "${sec}".`,
        code: 'incomplete_explanation_section',
      })),
      'output'
    )
  }
}

/**
 * Service orchestrating component explanation and citation grounding.
 */
export class ComponentExplainer {
  private readonly retriever: SemanticRetriever
  private readonly generationProvider: GenerationProvider

  constructor(deps: ComponentExplainerDependencies) {
    this.retriever = deps.retriever
    this.generationProvider = deps.generationProvider
  }

  /**
   * Evaluates whether an explanation request can be reliably and completely
   * answered using already generated and validated architecture context without
   * invoking an upstream LLM inference call.
   */
  static canReuseArchitectureContext(
    component: ArchitectureComponent,
    request: ExplainComponentRequest
  ): boolean {
    // 1. Explicit deep analysis requests bypass fast-path context reuse
    if (request.forceGeneration) {
      return false
    }

    // 2. Specific user inquiries always require live retrieval & generation
    if (request.query && request.query.trim().length > 0) {
      return false
    }

    const hasDescription = Boolean(component.description && component.description.trim().length > 0)
    const hasRationale = Boolean(component.rationale && component.rationale.trim().length > 0)
    const hasTradeOffs = Boolean(component.tradeOffs && component.tradeOffs.length > 0)
    const hasAlternatives = Boolean(component.alternatives && component.alternatives.length > 0)

    // 3. 'all' focus requires complete coverage across all architectural facets
    if (request.focus === 'all') {
      return hasDescription && hasRationale && hasTradeOffs && hasAlternatives
    }

    // 4. Failure mode focus requires risks affecting this component to be explicitly declared
    if (request.focus === 'failure-modes') {
      return request.architecture.risks.some(
        (r) => r.affectedComponentIds?.includes(component.id)
      )
    }

    // 5. Specific focused facets can be answered if their respective domain fields are populated
    if (request.focus === 'rationale') {
      return hasRationale
    }

    if (request.focus === 'trade-offs') {
      return hasTradeOffs
    }

    if (request.focus === 'alternatives') {
      return hasAlternatives
    }

    // 6. Default 'overview' or unspecified focus: requires core identity, rationale, and trade-offs/alternatives
    return hasDescription && hasRationale && (hasTradeOffs || hasAlternatives)
  }

  canReuseArchitectureContext(
    component: ArchitectureComponent,
    request: ExplainComponentRequest
  ): boolean {
    return ComponentExplainer.canReuseArchitectureContext(component, request)
  }

  /**
   * Deterministically synthesizes an explanation from existing architecture context,
   * avoiding unnecessary LLM calls while maintaining high technical fidelity.
   */
  static buildExplanationFromArchitectureContext(
    component: ArchitectureComponent,
    architecture: Architecture,
    focus?: ComponentExplanationFocus
  ): ExplainComponentResponse {
    const sections: string[] = []

    // 1. Purpose & Architectural Fit
    sections.push(`## Purpose & Architectural Fit`)
    sections.push(
      `**${component.name}** operates as a **${component.type}** within the **${architecture.title}** system.\n\n${component.description}`
    )

    // 2. Selection Rationale
    if (component.rationale) {
      sections.push(`## Selection Rationale`)
      sections.push(component.rationale)
    }

    // 3. Topology & Integration
    const incoming = architecture.connections.filter((c) => c.targetComponentId === component.id)
    const outgoing = architecture.connections.filter((c) => c.sourceComponentId === component.id)
    const relatedIds = new Set<string>()

    sections.push(`## Architectural Integration`)
    if (incoming.length > 0 || outgoing.length > 0) {
      if (incoming.length > 0) {
        sections.push(`**Upstream Integration:**`)
        for (const inc of incoming) {
          relatedIds.add(inc.sourceComponentId)
          const src = architecture.components.find((c) => c.id === inc.sourceComponentId)
          const proto = typeof inc.protocol === 'object' ? inc.protocol.name : inc.protocol ?? 'standard'
          sections.push(
            `- Receives requests from **${src ? src.name : inc.sourceComponentId}** via \`${proto.toUpperCase()}\`${inc.description ? ` (${inc.description})` : ''}.`
          )
        }
      }
      if (outgoing.length > 0) {
        sections.push(`**Downstream Dependencies:**`)
        for (const out of outgoing) {
          relatedIds.add(out.targetComponentId)
          const tgt = architecture.components.find((c) => c.id === out.targetComponentId)
          const proto = typeof out.protocol === 'object' ? out.protocol.name : out.protocol ?? 'standard'
          sections.push(
            `- Communicates with **${tgt ? tgt.name : out.targetComponentId}** via \`${proto.toUpperCase()}\`${out.description ? ` (${out.description})` : ''}.`
          )
        }
      }
    } else {
      sections.push(
        `This component operates independently or connections have not been explicitly declared in the architecture topology.`
      )
    }

    // 4. Evaluated Alternatives
    sections.push(`## Evaluated Alternatives`)
    if (component.alternatives && component.alternatives.length > 0) {
      for (const alt of component.alternatives) {
        sections.push(`- **${alt.name}**: ${alt.rationale || 'Considered during architectural design.'}`)
      }
    } else {
      sections.push(`No alternative technologies were evaluated for this component in the declared architecture.`)
    }

    // 5. Accepted Trade-offs
    sections.push(`## Key Trade-Offs & Operational Considerations`)
    if (component.tradeOffs && component.tradeOffs.length > 0) {
      for (const to of component.tradeOffs) {
        sections.push(`- ${to}`)
      }
    } else {
      sections.push(
        `- Standard operational trade-offs apply for this component type in the declared architecture.`
      )
    }

    // 6. Relevant Failure Modes & Risks
    sections.push(`## Failure Modes & Mitigations`)
    const relevantRisks = architecture.risks.filter(
      (r) => r.affectedComponentIds?.includes(component.id)
    )
    if (relevantRisks.length > 0) {
      for (const risk of relevantRisks) {
        sections.push(
          `- **${risk.title}** [${risk.severity.toUpperCase()} / ${risk.category}]: ${risk.description}${risk.mitigation ? ` *Mitigation: ${risk.mitigation}*` : ''}`
        )
      }
    } else {
      sections.push(
        `- Standard operational failure modes apply for this component type under high-concurrency workloads.`
      )
    }

    // Filter relevant sections if a specific focus is requested
    let finalExplanation = sections.join('\n\n')
    if (focus === 'rationale' && component.rationale) {
      finalExplanation = `## Selection Rationale\n\n${component.rationale}`
    } else if (focus === 'trade-offs' && component.tradeOffs?.length) {
      finalExplanation = `## Key Trade-Offs & Operational Considerations\n\n${component.tradeOffs.map((t) => `- ${t}`).join('\n')}`
    } else if (focus === 'alternatives' && component.alternatives?.length) {
      finalExplanation = `## Evaluated Alternatives\n\n${component.alternatives.map((a) => `- **${a.name}**: ${a.rationale || 'Evaluated'}`).join('\n')}`
    } else if (focus === 'failure-modes' && relevantRisks.length > 0) {
      finalExplanation = `## Failure Modes & Mitigations\n\n${relevantRisks.map((r) => `- **${r.title}** [${r.severity.toUpperCase()} / ${r.category}]: ${r.description}${r.mitigation ? ` *Mitigation: ${r.mitigation}*` : ''}`).join('\n')}`
    }

    // Resolve authoritative citations from architecture matching component.citationIds
    const resolvedCitations = architecture.citations
      .filter((c) => component.citationIds.includes(c.id) && citationSchema.safeParse(c).success)
      .map((c) => ({
        ...c,
        metadata: {
          ...c.metadata,
          provenance: 'architecture',
        },
      }))

    const payload: ExplainComponentResponse = {
      componentId: component.id,
      explanation: finalExplanation,
      citations: resolvedCitations,
      relatedComponentIds: Array.from(relatedIds),
    }

    const validation = explainComponentResponseSchema.safeParse(payload)
    if (!validation.success) {
      throw new ArchitectureValidationError(
        'Synthesized component explanation violated response schema.',
        validation.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
        'output'
      )
    }

    return validation.data
  }

  buildExplanationFromArchitectureContext(
    component: ArchitectureComponent,
    architecture: Architecture,
    focus?: ComponentExplanationFocus
  ): ExplainComponentResponse {
    return ComponentExplainer.buildExplanationFromArchitectureContext(
      component,
      architecture,
      focus
    )
  }

  /**
   * Executes the explanation pipeline for a target component within an architecture.
   */
  async explain(
    request: ExplainComponentRequest,
    options?: ExplainExecutionOptions
  ): Promise<ExplainComponentResponse> {

    // 1. Validate request payload against canonical schema
    const requestValidation = explainComponentRequestSchema.safeParse(request)
    if (!requestValidation.success) {
      const details = requestValidation.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
      throw new ArchitectureValidationError('Invalid component explanation request.', details)
    }

    const { componentId, architecture, focus, query } = requestValidation.data

    // 2. Validate that target component exists in the architecture
    const targetComponent = architecture.components.find((c) => c.id === componentId)
    if (!targetComponent) {
      throw new ComponentNotFoundError(componentId)
    }

    // 3. Fast-path: Reuse existing architecture context if sufficient
    const shouldForce = Boolean(options?.forceGeneration || requestValidation.data.forceGeneration)
    if (!shouldForce && this.canReuseArchitectureContext(targetComponent, requestValidation.data)) {
      const cachedResponse = this.buildExplanationFromArchitectureContext(
        targetComponent,
        architecture,
        focus
      )
      return cachedResponse
    }

    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 4. Construct focused semantic retrieval query
    const queryText = buildRetrievalQueryForComponent(targetComponent, architecture, focus, query)
    let retrievalResult: RetrievalResult

    try {
      retrievalResult = await this.retriever.retrieve({
        query: queryText,
        topK: 5,
        minScore: 0.5,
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
          `Semantic retrieval for component explanation failed: ${err.message}`,
          'SERVICE_UNAVAILABLE'
        )
      }
      throw new GenerationError(
        `Unexpected failure during explanation retrieval: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (options?.signal?.aborted) {
      const abortErr = new Error('This operation was aborted')
      abortErr.name = 'AbortError'
      throw abortErr
    }

    // 5. Construct grounded explanation prompt
    const prompt = buildExplanationPrompt(
      targetComponent,
      architecture,
      retrievalResult,
      focus,
      query
    )

    // 6. Invoke Workers AI text generation provider with explicit 1,024 token cap
    const rawOutput = await this.generationProvider.generate(prompt, {
      maxTokens: 1024,
      signal: options?.signal,
      onUsage: options?.onUsage,
    })

    // 7. Parse model output (JSON object or fallback to direct markdown)
    let explanationText = ''
    const candidateCitedIds: string[] = []
    const candidateRelatedIds: string[] = []

    try {
      const parsed = parseGenerationJson(rawOutput)
      if (typeof parsed.explanation === 'string' && parsed.explanation.trim().length > 0) {
        explanationText = parsed.explanation.trim()
        const textCiteMatches = explanationText.matchAll(/\[CITE:([^\]]+)\]/g)
        for (const m of textCiteMatches) {
          if (m[1]?.trim()) {
            candidateCitedIds.push(m[1].trim())
          }
        }
      }
      if (Array.isArray(parsed.citedIds)) {
        for (const id of parsed.citedIds) {
          if (typeof id === 'string' && id.trim()) {
            candidateCitedIds.push(id.trim())
          }
        }
      }
      if (Array.isArray(parsed.relatedComponentIds)) {
        for (const id of parsed.relatedComponentIds) {
          if (typeof id === 'string' && id.trim()) {
            candidateRelatedIds.push(id.trim())
          }
        }
      }
    } catch {
      // Fallback: If model emitted markdown text directly, strip code fences if present
      const cleaned = rawOutput
        .replace(/^```(?:markdown|md)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim()
      explanationText = cleaned || 'Architectural explanation generated.'

      // Extract any [CITE:xyz] tags from the text
      const citeMatches = explanationText.matchAll(/\[CITE:([^\]]+)\]/g)
      for (const m of citeMatches) {
        if (m[1]?.trim()) {
          candidateCitedIds.push(m[1].trim())
        }
      }
    }

    // Validate that the output meets completeness requirements (four sections with substantive content)
    validateExplanationCompleteness(explanationText)

    // 8. Citation Resolution (Subphase 8.4):
    // Collect authoritative citations pool from architecture and active retrieval
    const authoritativeCitationMap = new Map<string, { citation: Citation; isFresh: boolean }>()
    for (const cite of architecture.citations) {
      if (cite?.id && citationSchema.safeParse(cite).success) {
        authoritativeCitationMap.set(cite.id, { citation: cite, isFresh: false })
      }
    }
    // Freshly retrieved D1-backed citations take precedence
    for (const cite of retrievalResult.citations) {
      if (cite?.id && citationSchema.safeParse(cite).success) {
        authoritativeCitationMap.set(cite.id, { citation: cite, isFresh: true })
      }
    }

    // Resolve genuine citation objects, filtering out ungrounded/invented IDs
    const resolvedCitations: Citation[] = []
    const seenCitationIds = new Set<string>()

    // Include ONLY citations explicitly referenced by the model that resolve to authentic sources
    for (const id of candidateCitedIds) {
      const entry = authoritativeCitationMap.get(id)
      if (entry && !seenCitationIds.has(entry.citation.id)) {
        seenCitationIds.add(entry.citation.id)
        resolvedCitations.push({
          ...entry.citation,
          metadata: {
            ...entry.citation.metadata,
            provenance: entry.isFresh ? 'freshly-retrieved' : 'architecture',
          },
        })
      }
    }

    // Strip ungrounded [CITE:...] tags that could not be resolved against authentic sources
    explanationText = explanationText
      .replace(/\[CITE:([^\]]+)\]/g, (match, id) => {
        const trimmed = id.trim()
        return seenCitationIds.has(trimmed) ? match : ''
      })
      .replace(/[ \t]{2,}/g, ' ')

    // If retrieval yielded zero chunks, append explicit evidence boundary disclosure
    if (retrievalResult.chunks.length === 0 && !explanationText.includes('Literature evidence')) {
      explanationText += `\n\n> **Evidence Note**: No direct empirical literature was found meeting the relevance threshold (score >= 0.5) for this component query; reasoning is derived from canonical distributed systems principles and declared architecture constraints.`
    }

    // 9. Derive valid related component IDs from topology neighbors
    const validComponentIds = new Set(architecture.components.map((c) => c.id))
    const finalRelatedIds = new Set<string>()

    // Direct connections
    for (const conn of architecture.connections) {
      if (conn.sourceComponentId === targetComponent.id && validComponentIds.has(conn.targetComponentId)) {
        finalRelatedIds.add(conn.targetComponentId)
      }
      if (conn.targetComponentId === targetComponent.id && validComponentIds.has(conn.sourceComponentId)) {
        finalRelatedIds.add(conn.sourceComponentId)
      }
    }

    // Add model candidate related IDs if they are valid components
    for (const id of candidateRelatedIds) {
      if (validComponentIds.has(id) && id !== targetComponent.id) {
        finalRelatedIds.add(id)
      }
    }

    const responsePayload: ExplainComponentResponse = {
      componentId: targetComponent.id,
      explanation: explanationText,
      citations: resolvedCitations,
      relatedComponentIds: Array.from(finalRelatedIds),
    }

    // 10. Validate response against contract schema
    const responseValidation = explainComponentResponseSchema.safeParse(responsePayload)
    if (!responseValidation.success) {
      const details = responseValidation.error.issues.map((i) => ({
        field: i.path.join('.'),
        message: i.message,
        code: i.code,
      }))
      throw new ArchitectureValidationError(
        'Component explanation violated contract schema.',
        details,
        'output'
      )
    }

    return responseValidation.data
  }
}
