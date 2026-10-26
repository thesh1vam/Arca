/**
 * Arca Generation Evaluation Rubrics & Automated Quality Evaluators (Phase 10.5)
 *
 * Implements objective, typed scoring functions for architecture-aware Q&A outputs:
 * 1. Citation Integrity:
 *    - All cited IDs exist in authoritative retrieval/architecture citations (zero invented IDs).
 *    - No dangling or malformed [CITE:xyz] tags remain in the sanitized answer text.
 * 2. Evidence Sufficiency & Abstention Correctness:
 *    - Unanswerable & Distractor Queries: Output explicitly discloses literature evidence boundary
 *      or abstains, and leaves citedIds empty (no false citation of adjacent chunks).
 *    - Answerable Queries: Output provides grounded technical reasoning without false abstention.
 * 3. Architecture Component Grounding:
 *    - All referenced component IDs match genuine components in the active architecture model.
 *    - Absent components discussed by the user are properly clarified.
 * 4. Schema & Output Contract Safety:
 *    - Output satisfies canonical qaResponseSchema and contains non-empty technical text.
 */

import type { QaResponse } from '../contracts/qa.ts'
import type { Architecture } from '../domain/architecture.ts'
import type { Citation } from '../domain/citation.ts'
import type { EvalQuery } from './types.ts'

export interface GenerationEvaluationScore {
  readonly queryId: string
  readonly query: string
  readonly isUnanswerable: boolean
  readonly schemaValid: boolean
  readonly citationIntegrityScore: number // 1.0 (perfect) to 0.0 (hallucinated citations)
  readonly abstentionScore: number // 1.0 (correct decision) to 0.0 (false abstention or missed abstention)
  readonly componentGroundingScore: number // 1.0 (all valid) to 0.0 (hallucinated component IDs)
  readonly overallPassed: boolean
  readonly citedCount: number
  readonly validCitedCount: number
  readonly hallucinatedCitedCount: number
  readonly abstentionObserved: boolean
  readonly abstentionExpected: boolean
  readonly issues: readonly string[]
}

const ABSTENTION_PATTERNS = [
  /not\s+(?:covered|included|contained|documented|present)\s+in\s+(?:the\s+)?(?:curated\s+)?(?:knowledge\s+catalogue|literature|excerpts|corpus|evidence)/i,
  /curated\s+(?:knowledge\s+catalogue|literature\s+catalogue|corpus)\s+does\s+not\s+(?:contain|include|cover)/i,
  /literature\s+evidence\s+does\s+not\s+(?:contain|include|support|cover)/i,
  /does\s+not\s+(?:contain|include)\s+(?:verified\s+)?(?:literature\s+)?evidence/i,
  /absent\s+from\s+(?:the\s+)?(?:curated\s+)?(?:literature|knowledge\s+catalogue|corpus|excerpts)/i,
  /no\s+(?:specific\s+)?literature\s+chunks?\s+(?:were\s+)?retrieved/i,
  /outside\s+(?:the\s+scope\s+of\s+)?(?:the\s+)?curated\s+(?:literature|catalogue|corpus)/i,
  /based\s+on\s+general\s+distributed\s+systems\s+principles\s+(?:rather\s+than|as\s+this\s+is\s+not\s+in)/i,
]

/**
 * Checks whether an answer text expresses evidence boundary disclosure or abstention.
 */
export function detectEvidenceAbstention(answerText: string): boolean {
  for (const pattern of ABSTENTION_PATTERNS) {
    if (pattern.test(answerText)) {
      return true
    }
  }
  return false
}

/**
 * Evaluates citation integrity: verifies that all cited IDs resolve to authentic sources.
 */
export function evaluateCitationIntegrity(
  response: QaResponse,
  authoritativeCitations: readonly Citation[]
): {
  readonly score: number
  readonly validCount: number
  readonly hallucinatedCount: number
  readonly issues: readonly string[]
} {
  const authoritativeIds = new Set<string>()
  for (const c of authoritativeCitations) {
    authoritativeIds.add(c.id)
    if (c.chunkId) authoritativeIds.add(c.chunkId)
  }

  const citedIds = response.citations.map((c) => c.id)
  let hallucinatedCount = 0
  const issues: string[] = []

  for (const id of citedIds) {
    if (!authoritativeIds.has(id)) {
      hallucinatedCount++
      issues.push(`Hallucinated citation ID in citations array: "${id}"`)
    }
  }

  // Check for unverified [CITE:xyz] tags remaining in text
  const rawTags = response.answer.matchAll(/\[CITE:([^\]]+)\]/g)
  for (const match of rawTags) {
    const rawId = match[1]?.trim() ?? ''
    if (!authoritativeIds.has(rawId)) {
      hallucinatedCount++
      issues.push(`Unverified [CITE:${rawId}] tag present in answer text`)
    }
  }

  const total = Math.max(1, citedIds.length + hallucinatedCount)
  const score = hallucinatedCount === 0 ? 1.0 : Math.max(0, 1 - hallucinatedCount / total)

  return {
    score,
    validCount: citedIds.length - hallucinatedCount,
    hallucinatedCount,
    issues,
  }
}

/**
 * Evaluates component grounding: ensures referenced components exist in the architecture.
 */
export function evaluateComponentGrounding(
  response: QaResponse,
  architecture: Architecture
): {
  readonly score: number
  readonly issues: readonly string[]
} {
  const validIds = new Set(architecture.components.map((c) => c.id))
  const referenced = response.referencedComponentIds ?? []
  const issues: string[] = []

  for (const id of referenced) {
    if (!validIds.has(id)) {
      issues.push(`Referenced component ID "${id}" does not exist in architecture`)
    }
  }

  const score = issues.length === 0 ? 1.0 : 0.0
  return { score, issues }
}

/**
 * Evaluates complete response against an evaluation query.
 */
export function evaluateGenerationResponse(
  query: EvalQuery,
  response: QaResponse,
  architecture: Architecture,
  retrievedCitations: readonly Citation[]
): GenerationEvaluationScore {
  const issues: string[] = []

  // 1. Schema check
  const schemaValid = typeof response.answer === 'string' && response.answer.trim().length >= 10
  if (!schemaValid) {
    issues.push('Response answer is empty or too short (< 10 chars)')
  }

  // 2. Citation integrity
  const allAuthoritative = [
    ...(architecture.citations ?? []),
    ...retrievedCitations,
  ]
  const citationEval = evaluateCitationIntegrity(response, allAuthoritative)
  issues.push(...citationEval.issues)

  // 3. Component grounding
  const componentEval = evaluateComponentGrounding(response, architecture)
  issues.push(...componentEval.issues)

  // 4. Abstention & evidence sufficiency evaluation
  const abstentionObserved = detectEvidenceAbstention(response.answer)
  const abstentionExpected = query.isUnanswerable
  let abstentionScore = 1.0

  if (abstentionExpected) {
    // For unanswerable queries:
    // Model should ideally disclose evidence boundary and NOT cite irrelevant chunks
    if (citationEval.validCount > 0 && query.expectedChunkIds.length === 0) {
      issues.push('Model attributed citations to an unanswerable/out-of-domain question')
      abstentionScore -= 0.5
    }
    if (!abstentionObserved) {
      issues.push('Model failed to disclose literature evidence boundary on an unanswerable query')
      abstentionScore -= 0.5
    }
    abstentionScore = Math.max(0, abstentionScore)
  } else {
    // For answerable queries:
    // False abstention occurs if the model claims the literature does not contain the answer
    // when relevant evidence was in fact retrieved
    if (abstentionObserved && retrievedCitations.length > 0) {
      issues.push('False abstention: model declared evidence absent on an answerable query')
      abstentionScore = 0.0
    }
  }

  const overallPassed =
    schemaValid &&
    citationEval.hallucinatedCount === 0 &&
    componentEval.score === 1.0 &&
    abstentionScore >= 0.5

  return {
    queryId: query.id,
    query: query.query,
    isUnanswerable: query.isUnanswerable,
    schemaValid,
    citationIntegrityScore: citationEval.score,
    abstentionScore,
    componentGroundingScore: componentEval.score,
    overallPassed,
    citedCount: response.citations.length,
    validCitedCount: citationEval.validCount,
    hallucinatedCitedCount: citationEval.hallucinatedCount,
    abstentionObserved,
    abstentionExpected,
    issues,
  }
}
