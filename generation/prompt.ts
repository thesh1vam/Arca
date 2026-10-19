/**
 * Arca Architecture Generation Prompt Builder (Phase 6)
 *
 * Constructs deterministic, structured prompts grounding distributed system
 * synthesis on validated user requirements and Phase 5 semantic retrieval results.
 */

import type { GenerateArchitectureOptions } from '../contracts/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import type { RetrievalResult } from '../retrieval/types.ts'
import type { GenerationPrompt } from './types.ts'

export const SYSTEM_ARCHITECT_PROMPT = `You are Arca's principal distributed systems architect.
Your task is to synthesize a complete, production-grade distributed software architecture strictly grounded in authoritative engineering literature and user requirements.

CRITICAL INSTRUCTIONS & CONSTRAINTS:
1. OUTPUT FORMAT: Output ONLY valid, raw JSON. Do NOT include markdown code fences (\`\`\`json), explanations, or text outside the JSON object.
2. GROUNDING & CITATIONS:
   - When justifying components, use ONLY the exact chunkId values listed in the "RETRIEVED KNOWLEDGE BASE EVIDENCE" section for the component's citationIds.
   - Do NOT invent chunk IDs, URLs, or external references. If no evidence was retrieved, leave citationIds empty.
3. ASSUMPTIONS:
   - If requirements are underspecified or incomplete, explicitly declare your assumptions in the "assumptions" array.
   - Do NOT silently present assumptions or design choices as user-provided facts.
4. COMPONENT INTEGRITY:
   - Every component must have a unique, stable "id" (e.g., "cmp-gateway", "cmp-auth-service", "cmp-main-db").
   - "type" must be one of: "client", "gateway", "load-balancer", "service", "database", "cache", "queue", "event-stream", "storage", "worker", "cdn", "external", "other".
   - Include realistic "rationale", evaluated "alternatives" (with name and rationale), accepted "tradeOffs", and supporting "citationIds".
5. CONNECTION INTEGRITY:
   - Every connection must connect two distinct components ("sourceComponentId" !== "targetComponentId").
   - Self-connections are strictly forbidden.
   - Both "sourceComponentId" and "targetComponentId" must reference valid component IDs defined in "components".
   - "protocol" should be a valid protocol: "http", "https", "grpc", "websocket", "tcp", "udp", "graphql", "kafka", "amqp", "sql", "redis", or "custom".
6. DATA FLOWS & RISKS:
   - Include key end-to-end data flows with sequential steps where componentId and targetComponentId reference existing components.
   - Identify concrete risks with realistic categories ("bottleneck", "failure-mode", "single-point-of-failure", "data-loss", "latency", "scalability", "security", "consistency", "other"), severity ("low", "medium", "high", "critical"), and mitigations.
`

/**
 * Builds a deterministic prompt payload for Workers AI text generation.
 */
export function buildArchitecturePrompt(
  requirements: Requirements,
  retrievalResult: RetrievalResult,
  options?: GenerateArchitectureOptions
): GenerationPrompt {
  const parts: string[] = []

  // 1. System Requirements Section
  parts.push(`=== SYSTEM REQUIREMENTS ===`)
  parts.push(`System Name: ${requirements.systemName}`)
  parts.push(`Description: ${requirements.description}`)

  if (requirements.functionalRequirements.length > 0) {
    parts.push(`Functional Requirements:`)
    for (const req of requirements.functionalRequirements) {
      parts.push(`- [${req.id}] ${req.description}${req.priority ? ` (Priority: ${req.priority})` : ''}`)
    }
  }

  if (requirements.nonFunctionalRequirements.length > 0) {
    parts.push(`Non-Functional Requirements:`)
    for (const req of requirements.nonFunctionalRequirements) {
      parts.push(
        `- [${req.id}] (${req.category}) ${req.description}${req.target ? ` [Target: ${req.target}]` : ''}`
      )
    }
  }

  if (requirements.constraints.length > 0) {
    parts.push(`Engineering Constraints:`)
    for (const con of requirements.constraints) {
      parts.push(`- [${con.id}] ${con.description}${con.category ? ` (${con.category})` : ''}`)
    }
  }

  if (requirements.assumptions.length > 0) {
    parts.push(`Initial User Assumptions:`)
    for (const assumption of requirements.assumptions) {
      parts.push(`- ${assumption}`)
    }
  }

  // 2. Generation Options Section
  if (options) {
    parts.push(`\n=== DESIGN DIRECTIVES ===`)
    if (options.targetEnvironment) {
      parts.push(`Target Environment: ${options.targetEnvironment}`)
    }
    if (options.primaryOptimization) {
      parts.push(`Primary Optimization Goal: ${options.primaryOptimization}`)
    }
  }

  // 3. Retrieved Knowledge Base Evidence Section
  parts.push(`\n=== RETRIEVED KNOWLEDGE BASE EVIDENCE ===`)
  if (retrievalResult.chunks.length === 0) {
    parts.push(`No direct knowledge base evidence matched this query. Synthesize standard distributed systems best practices, state all assumptions clearly, and leave component citationIds empty.`)
  } else {
    for (let i = 0; i < retrievalResult.chunks.length; i++) {
      const chunk = retrievalResult.chunks[i]
      if (!chunk) continue
      parts.push(`--- Evidence Item ${i + 1} ---`)
      parts.push(`Chunk ID: ${chunk.chunkId}`)
      parts.push(`Source: ${chunk.sourceTitle} (${chunk.sourceType})`)
      parts.push(`Section: ${chunk.sectionTitle}`)
      parts.push(`Content: ${chunk.content}`)
    }
  }

  // 4. Required JSON Output Structure
  parts.push(`\n=== REQUIRED JSON OUTPUT STRUCTURE ===
Generate a JSON object matching this exact structure:
{
  "id": "arch-${requirements.id}",
  "title": "${requirements.systemName} Architecture",
  "summary": "<Executive summary of the design>",
  "assumptions": [
    "<Assumption 1>",
    "<Assumption 2>"
  ],
  "components": [
    {
      "id": "cmp-1",
      "name": "<Component Name>",
      "type": "<service | gateway | database | cache | queue | event-stream | worker | ...>",
      "description": "<What this component does>",
      "rationale": "<Why this architectural component was chosen>",
      "alternatives": [
        { "name": "<Alternative 1>", "rationale": "<Why not chosen>" }
      ],
      "tradeOffs": ["<Trade-off 1>", "<Trade-off 2>"],
      "citationIds": ["<chunkId from evidence if applicable>"]
    }
  ],
  "connections": [
    {
      "id": "conn-1",
      "sourceComponentId": "cmp-1",
      "targetComponentId": "cmp-2",
      "protocol": "https",
      "description": "<Interaction description>",
      "isBidirectional": false,
      "isAsync": false
    }
  ],
  "dataFlows": [
    {
      "id": "flow-1",
      "name": "<Flow Name>",
      "description": "<End-to-end description>",
      "type": "read",
      "componentIds": ["cmp-1", "cmp-2"],
      "steps": [
        {
          "stepNumber": 1,
          "componentId": "cmp-1",
          "targetComponentId": "cmp-2",
          "action": "<Action taken>",
          "payload": "<Data transferred>"
        }
      ]
    }
  ],
  "risks": [
    {
      "id": "risk-1",
      "title": "<Risk Title>",
      "category": "single-point-of-failure",
      "severity": "high",
      "description": "<Risk detail>",
      "mitigation": "<Mitigation strategy>",
      "affectedComponentIds": ["cmp-1"]
    }
  ]
}
`)

  return {
    systemPrompt: SYSTEM_ARCHITECT_PROMPT,
    userPrompt: parts.join('\n'),
  }
}
