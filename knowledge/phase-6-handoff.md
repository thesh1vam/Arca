# Arca Architecture Generation — Phase 6 Implementation & Phase 7 Handoff

This document defines the generation pipeline, provider configuration, validation and grounding guarantees, limitations, and integration boundary from Phase 6 (Architecture Generation) to Phase 7 (Interactive Visualizer / React Flow).

---

## 1. End-to-End Generation Pipeline

```
Client Request (POST /api/architecture/generate)
  │
  ▼
1. Request Contract Validation (`generateArchitectureRequestSchema`)
   - Validates system requirements, optional constraints, options (topK, minScore)
   - Bounded request size and string length validation
  │
  ▼
2. Semantic Retrieval (`SemanticRetriever.retrieve`)
   - Converts requirements & constraints into focused distributed systems query
   - Workers AI embeddings (`@cf/baai/bge-base-en-v1.5`)
   - Vectorize v2 nearest-neighbor search with cosine distance
   - D1 SQLite hydration (`chunks` INNER JOIN `documents`)
   - Context deduplication, source diversity, and token budgeting (default 1500 tokens)
   - Authentic citations constructed from database metadata
  │
  ▼
3. Grounded Prompt Construction (`buildArchitecturePrompt`)
   - Deterministic prompt including user requirements and ranked engineering evidence
   - Anti-hallucination directives: forbids inventing source URLs, authors, or uncited facts
   - Explicit instructions to state assumptions when requirements are underspecified
   - Strict JSON-only output format specifying canonical `ArchitectureModel` structure
  │
  ▼
4. Workers AI Inference (`GenerationProvider.generateArchitectureJson`)
   - Production: `CloudflareWorkersAIGenerationProvider`
     * Native edge binding: `env.AI.run('@cf/meta/llama-3.3-70b-instruct-fp8-fast', ...)`
     * REST fallback: Cloudflare AI Gateway / REST endpoint with Bearer token
     * Low temperature (`0.1`) for deterministic structural fidelity
     * Explicit timeout control via `AbortSignal.timeout` (default 60s)
   - Testing/Offline: `MockGenerationProvider`
  │
  ▼
5. Structured JSON Extraction & Parsing (`parseGenerationJson`)
   - Strips Markdown fences (```json ... ```) and leading/trailing conversational text
   - Defensive boundary: rejects empty responses, non-JSON strings, and top-level arrays/primitives
   - Maps JSON parse errors to typed `GenerationParsingError`
  │
  ▼
6. Schema Validation (`architectureModelSchema.safeParse`)
   - Canonical Zod schema validation matching `domain/architecture.ts`
   - Validates component types, tiers, sync/async protocols, severity levels, flows, risks
  │
  ▼
7. Cross-Field Integrity Checks (`verifyArchitectureIntegrity`)
   - Component uniqueness: rejects duplicate component IDs
   - Component ID format: non-empty, trimmed identifier strings
   - Connection validation: verifies both `sourceComponentId` and `targetComponentId` exist
   - Disallows self-connections (`sourceComponentId !== targetComponentId`)
   - Data flow validation: ensures every flow step references an existing component ID
   - Risk validation: ensures all `affectedComponentIds` exist in the architecture
  │
  ▼
8. Citation Grounding & Resolution
   - Strict citation grounding: every citation ID referenced in components or top-level list must exist in the retrieved evidence
   - Metadata resolution: replaces model-generated citation fields with authentic metadata (`canonicalUrl`, `publisher`, `snippet`, `author`) from the Phase 5 retrieval result
   - Disallows model-invented external URLs or citations
  │
  ▼
Output: Canonical `ApiResponse<GenerateArchitectureResponse>` (`{ success: true, data: { architecture, citations, generatedAt } }`)
```

---

## 2. Component Directory Structure

| Module | File | Responsibility |
|---|---|---|
| `generation/types.ts` | `generation/types.ts` | Type definitions for prompt options, providers, configs, and error hierarchy. |
| `generation/prompt.ts` | `generation/prompt.ts` | Deterministic prompt builder with grounding evidence and anti-hallucination rules. |
| `generation/parser.ts` | `generation/parser.ts` | Robust JSON extractor stripping markdown fences and conversational wrappers. |
| `generation/integrity.ts` | `generation/integrity.ts` | Cross-field relational checks and authoritative citation grounding. |
| `generation/provider.ts` | `generation/provider.ts` | Cloudflare Workers AI provider (native binding + REST fallback) and test mock. |
| `generation/generator.ts` | `generation/generator.ts` | Orchestrator pipeline connecting retrieval, prompt, LLM, parser, and integrity. |
| `generation/index.ts` | `generation/index.ts` | Public export boundary for the generation subsystem. |
| `app/api/architecture/generate/route.ts` | Route Handler | Edge API endpoint validating requests and mapping errors to canonical responses. |

---

## 3. Workers AI Model & Binding Behavior

1. **Model Selection**:
   - Default: `@cf/meta/llama-3.3-70b-instruct-fp8-fast`.
   - Actively supported, high-fidelity reasoning capacity within Cloudflare Workers AI free tier limits (10,000 neurons/day, ~315 neurons per architecture generation).
2. **Binding & Execution**:
   - Native binding: Uses Cloudflare `env.AI` (`AiTextBinding`), invoking `ai.run(model, { messages, max_tokens, temperature })`.
   - REST fallback: For external CLI scripts or containerized environments with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
3. **Structured Output Handling**:
   - Cloudflare Workers AI model endpoints may wrap responses in `{ response: string }`.
   - The provider unwraps `{ response }`, strings, or direct objects cleanly.
   - `parseGenerationJson` extracts the outermost `{ ... }` JSON block to protect against preamble text (e.g., "Here is your architecture:") or postamble commentary.
4. **Resilience & Timeouts**:
   - Configurable timeout (default: 30,000ms) enforced through `AbortController`.
   - Model execution failures map to `GenerationProviderError` with descriptive codes (`PROVIDER_TIMEOUT`, `PROVIDER_UNAVAILABLE`, `RATE_LIMITED`, `INVALID_RESPONSE`).

---

## 4. Grounding and Integrity Guarantees

1. **Anti-Hallucination Grounding**:
   - The model is provided authentic retrieved chunks with assigned citation IDs (`cite-1`, `cite-2`, etc.).
   - Model citations are cross-referenced against `retrievedEvidenceMap`. Any citation ID not in the evidence pool triggers `ArchitectureGroundingError`.
   - Citation metadata (URLs, publishers, authors) is overwritten with the authentic database records from Phase 5, neutralizing model-invented links.
2. **Graph Relational Integrity**:
   - **No Dangling Connections**: Every `sourceComponentId` and `targetComponentId` must resolve to a declared component.
   - **No Self-Connections**: Connections from a component to itself are rejected as invalid topology.
   - **No Orphaned Data Flows**: Every `step.componentId` in `dataFlows` must resolve to an existing component.
   - **No Orphaned Risks**: Every ID in `risk.affectedComponentIds` must reference an existing component.
   - **Unique Component IDs**: Component IDs must be unique within the architecture.
3. **Requirement Coverage & Assumption Tracking**:
   - Prompts mandate that unaddressed or underspecified requirements result in explicit entries in `architecture.assumptions`.

---

## 5. Phase 7 Interface (Visualizer / React Flow Handoff)

Phase 7 visualizes the canonical `ArchitectureModel` using React Flow nodes and edges:

```ts
import type { ArchitectureModel, Component, Connection } from '@/domain/architecture'

// Phase 7 consumers will map the validated architecture directly into React Flow graph structures:
function mapArchitectureToGraph(architecture: ArchitectureModel) {
  // 1. Nodes from components
  const nodes = architecture.components.map((comp: Component) => ({
    id: comp.id,
    type: comp.tier, // 'frontend' | 'gateway' | 'service' | 'database' | 'queue' | 'cache' | 'storage' | 'external'
    data: {
      title: comp.title,
      description: comp.description,
      responsibilities: comp.responsibilities,
      technologies: comp.technologies,
      reasoning: comp.reasoning,
      tradeoffs: comp.tradeoffs,
      citations: comp.citations,
    },
  }))

  // 2. Edges from connections (guaranteed valid endpoints and no self-loops)
  const edges = architecture.connections.map((conn: Connection) => ({
    id: conn.id,
    source: conn.sourceComponentId,
    target: conn.targetComponentId,
    label: conn.protocol,
    data: {
      description: conn.description,
      syncAsync: conn.syncAsync,
      dataFlowDirection: conn.dataFlowDirection,
    },
  }))

  return { nodes, edges, dataFlows: architecture.dataFlows, risks: architecture.risks }
}
```

---

## 6. Known Limitations

1. **Free Tier Execution Limits**: Cloudflare Workers free plan has a 10,000 neurons/day budget. Heavy generation tests should use `MockGenerationProvider`.
2. **Heuristic Architecture Correctness**: Structural validation and citation grounding guarantee topological validity and source traceability; they do not mathematically prove that the proposed architecture is optimal for all edge cases.
3. **Workers Execution Duration**: Complex multi-component synthesis under heavy LLM load can approach Cloudflare Workers free-tier CPU / wall-clock execution limits. Timeout is set to 30s.
