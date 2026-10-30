/**
 * Arca Architecture Semantic Integrity & Citation Grounding (Phase 6)
 *
 * Enforces cross-field semantic invariants and verifies citation grounding:
 * - Component ID uniqueness
 * - Connection endpoints existence & disallowance of self-connections
 * - Data flow and risk component reference validity
 * - Grounding verification against authentic Phase 5 retrieval citations
 * - Resolution of authoritative citation metadata (URLs, publishers, snippets)
 */

import { DOMAIN_LIMITS, type Architecture, type Citation } from '../domain/index.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  ArchitectureGroundingError,
  ArchitectureIntegrityError,
} from './types.ts'

export interface IntegrityVerificationResult {
  readonly architecture: Architecture
  readonly resolvedCitations: readonly Citation[]
}

/**
 * Validates cross-field semantic integrity invariants and grounds citations
 * against authoritative retrieval evidence.
 *
 * @throws {ArchitectureIntegrityError} on duplicate IDs, dangling connection references, or self-connections.
 * @throws {ArchitectureGroundingError} if the architecture references ungrounded citation IDs.
 */
export function verifyArchitectureIntegrity(
  rawArchitecture: Architecture,
  inputRequirements: Requirements,
  retrievedCitations: readonly Citation[]
): IntegrityVerificationResult {
  // 1. Component Uniqueness, Non-Emptiness, and Complexity Bounds
  if (!rawArchitecture.components || rawArchitecture.components.length === 0) {
    throw new ArchitectureIntegrityError(
      'Generated architecture contains no components. At least one component is required.'
    )
  }

  if (rawArchitecture.components.length > DOMAIN_LIMITS.MAX_COMPONENTS_COUNT) {
    throw new ArchitectureIntegrityError(
      `Generated architecture contains ${rawArchitecture.components.length} components, exceeding maximum allowed limit of ${DOMAIN_LIMITS.MAX_COMPONENTS_COUNT}.`
    )
  }

  if ((rawArchitecture.connections?.length ?? 0) > DOMAIN_LIMITS.MAX_CONNECTIONS_COUNT) {
    throw new ArchitectureIntegrityError(
      `Generated architecture contains ${rawArchitecture.connections!.length} connections, exceeding maximum allowed limit of ${DOMAIN_LIMITS.MAX_CONNECTIONS_COUNT}.`
    )
  }

  const componentIdSet = new Set<string>()
  for (const cmp of rawArchitecture.components) {
    const trimmedId = cmp.id?.trim()
    if (!trimmedId) {
      throw new ArchitectureIntegrityError('Architecture component has an empty or invalid id.')
    }
    if (componentIdSet.has(trimmedId)) {
      throw new ArchitectureIntegrityError(
        `Duplicate component ID "${trimmedId}" detected in architecture.`
      )
    }
    componentIdSet.add(trimmedId)
  }

  // 2. Connection Endpoint & Self-Connection Validation
  const connectionIdSet = new Set<string>()
  for (const conn of rawArchitecture.connections ?? []) {
    const trimmedId = conn.id?.trim()
    if (!trimmedId) {
      throw new ArchitectureIntegrityError('Component connection has an empty or invalid id.')
    }
    if (connectionIdSet.has(trimmedId)) {
      throw new ArchitectureIntegrityError(
        `Duplicate connection ID "${trimmedId}" detected in architecture.`
      )
    }
    connectionIdSet.add(trimmedId)

    if (!componentIdSet.has(conn.sourceComponentId)) {
      throw new ArchitectureIntegrityError(
        `Connection "${conn.id}" references non-existent sourceComponentId "${conn.sourceComponentId}".`
      )
    }

    if (!componentIdSet.has(conn.targetComponentId)) {
      throw new ArchitectureIntegrityError(
        `Connection "${conn.id}" references non-existent targetComponentId "${conn.targetComponentId}".`
      )
    }

    if (conn.sourceComponentId === conn.targetComponentId) {
      throw new ArchitectureIntegrityError(
        `Connection "${conn.id}" is a self-connection on component "${conn.sourceComponentId}". Self-connections are disallowed.`
      )
    }
  }

  // 3. Data Flow Component Reference Validation
  const flowIdSet = new Set<string>()
  for (const flow of rawArchitecture.dataFlows ?? []) {
    const trimmedId = flow.id?.trim()
    if (!trimmedId) {
      throw new ArchitectureIntegrityError('Data flow has an empty or invalid id.')
    }
    if (flowIdSet.has(trimmedId)) {
      throw new ArchitectureIntegrityError(
        `Duplicate data flow ID "${trimmedId}" detected in architecture.`
      )
    }
    flowIdSet.add(trimmedId)

    for (const cid of flow.componentIds ?? []) {
      if (!componentIdSet.has(cid)) {
        throw new ArchitectureIntegrityError(
          `Data flow "${flow.id}" references non-existent componentId "${cid}".`
        )
      }
    }

    for (const step of flow.steps ?? []) {
      if (!componentIdSet.has(step.componentId)) {
        throw new ArchitectureIntegrityError(
          `Data flow "${flow.id}" step ${step.stepNumber} references non-existent componentId "${step.componentId}".`
        )
      }
      if (step.targetComponentId && !componentIdSet.has(step.targetComponentId)) {
        throw new ArchitectureIntegrityError(
          `Data flow "${flow.id}" step ${step.stepNumber} references non-existent targetComponentId "${step.targetComponentId}".`
        )
      }
    }
  }

  // 4. Risk Affected Component Reference Validation
  const riskIdSet = new Set<string>()
  for (const risk of rawArchitecture.risks ?? []) {
    const trimmedId = risk.id?.trim()
    if (!trimmedId) {
      throw new ArchitectureIntegrityError('Architecture risk has an empty or invalid id.')
    }
    if (riskIdSet.has(trimmedId)) {
      throw new ArchitectureIntegrityError(
        `Duplicate risk ID "${trimmedId}" detected in architecture.`
      )
    }
    riskIdSet.add(trimmedId)

    for (const cid of risk.affectedComponentIds ?? []) {
      if (!componentIdSet.has(cid)) {
        throw new ArchitectureIntegrityError(
          `Risk "${risk.id}" references non-existent affectedComponentId "${cid}".`
        )
      }
    }
  }

  // 5. Citation Grounding & Authoritative Metadata Resolution
  // Build lookup index from authentic Phase 5 retrieval citations
  const retrievedMap = new Map<string, Citation>()
  for (const cit of retrievedCitations) {
    retrievedMap.set(cit.id, cit)
    if (cit.chunkId) {
      retrievedMap.set(cit.chunkId, cit)
    }
  }

  // Check component citation references
  const usedCitationIds = new Set<string>()
  for (const cmp of rawArchitecture.components) {
    for (const cid of cmp.citationIds ?? []) {
      if (!retrievedMap.has(cid)) {
        throw new ArchitectureGroundingError(
          `Component "${cmp.name}" (${cmp.id}) references ungrounded citation ID "${cid}" not present in retrieved knowledge base evidence.`
        )
      }
      usedCitationIds.add(cid)
    }

    for (const scid of cmp.sourceChunkIds ?? []) {
      if (!retrievedMap.has(scid)) {
        throw new ArchitectureGroundingError(
          `Component "${cmp.name}" (${cmp.id}) references ungrounded sourceChunkId "${scid}" not present in retrieved knowledge base evidence.`
        )
      }
      usedCitationIds.add(scid)
    }
  }

  // Check citations array in raw architecture
  for (const cit of rawArchitecture.citations ?? []) {
    if (!retrievedMap.has(cit.id)) {
      throw new ArchitectureGroundingError(
        `Architecture references ungrounded citation ID "${cit.id}" not present in retrieved knowledge base evidence.`
      )
    }
    usedCitationIds.add(cit.id)
  }

  // Resolve authoritative Citation instances exclusively from trusted retrieval
  const resolvedCitations: Citation[] = []
  const seenResolvedIds = new Set<string>()
  for (const cid of usedCitationIds) {
    const authoritative = retrievedMap.get(cid)
    if (authoritative && !seenResolvedIds.has(authoritative.id)) {
      seenResolvedIds.add(authoritative.id)
      resolvedCitations.push(authoritative)
    }
  }

  // Empty retrieval evidence boundary enforcement:
  // If no knowledge-base citations were retrieved, ensure this limitation is explicitly represented in assumptions
  const finalAssumptions = [...(rawArchitecture.assumptions ?? [])]
  const NO_EVIDENCE_ASSUMPTION =
    'No direct knowledge-base evidence was retrieved for this design; architecture was synthesized based on general distributed-systems principles without empirical citation backing.'
  if (retrievedCitations.length === 0) {
    const alreadyDocumented = finalAssumptions.some(
      (a) =>
        a.toLowerCase().includes('no direct knowledge-base') ||
        a.toLowerCase().includes('without empirical citation') ||
        a.toLowerCase().includes('no evidence')
    )
    if (!alreadyDocumented) {
      finalAssumptions.push(NO_EVIDENCE_ASSUMPTION)
    }
  }

  // 6. Assemble Final Grounded Architecture
  const verifiedArchitecture: Architecture = {
    ...rawArchitecture,
    assumptions: finalAssumptions,
    requirements: inputRequirements, // Strictly preserves original user requirements
    citations: resolvedCitations,    // 100% authoritative metadata from retrieval
    createdAt: rawArchitecture.createdAt ?? Date.now(),
    version: rawArchitecture.version ?? '1.0.0',
  }

  return {
    architecture: verifiedArchitecture,
    resolvedCitations,
  }
}
