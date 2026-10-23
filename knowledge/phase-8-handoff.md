# Arca Component Explanations & Citations — Phase 8 Implementation & Phase 9 Handoff

This document defines the architecture explanation model, context reuse engine, semantic retrieval-backed explainer, authentic citation resolution, trade-off communication, and the handoff boundary from Phase 8 (Component Explanations & Citations) to Phase 9 (Architecture-Aware Q&A).

---

## 1. End-to-End Explanation Pipeline

```
User Selects Component (`selectedComponentId` in `useSelectionState`)
  │
  ▼
1. Component Inspector Drawer (`ComponentInspector.tsx`)
   - Immediate display of core domain data: description, rationale, trade-offs, alternatives
   - Lists authentic citations with title, publisher, snippet, and canonical link
   - Provides "Deep Literature Analysis" controls with focus selector & custom inquiry
  │
  ▼
2. Explanation Request (`POST /api/component/explain`)
   - Contract payload: `{ componentId, architecture, focus?, query? }`
   - Validated against canonical `explainComponentRequestSchema`
  │
  ▼
3. Architecture Context Reuse Evaluation (`ComponentExplainer.canReuseArchitectureContext`)
   - Checks if component's existing validated context already completely answers the focus
   - Fast-Path (Subphase 8.2): If overview/rationale/trade-offs/alternatives are complete
     and no custom query is requested, synthesizes structured explanation directly
     from architecture domain model (Zero LLM inference latency, Zero cost)
  │
  ▼
4. Retrieval-Backed Synthesis (Subphase 8.3)
   - Triggered when custom query is provided or deep analysis is requested
   - Bounded query construction (`buildRetrievalQueryForComponent` <= 1950 chars)
   - Phase 5 `SemanticRetriever` executes top-K vector search against Vectorize & D1
   - Explicit disclosure if literature evidence is sparse / below threshold
  │
  ▼
5. Workers AI Inference (`buildExplanationPrompt` -> `GenerationProvider.generate`)
   - System prompt enforcing anti-hallucination, objective trade-offs, and topology awareness
   - Structured JSON output with markdown explanation, cited IDs, and related component IDs
   - Defensive fallback extraction if model emits unformatted markdown text
  │
  ▼
6. Authoritative Citation Resolution (Subphase 8.4)
   - Matches candidate citation IDs against authoritative retrieval & architecture pool
   - Filters out any hallucinated or ungrounded citation IDs
   - Returns genuine D1 metadata (`sourceTitle`, `publisher`, `canonicalUrl`, `snippet`, `licensingTier`)
   - Never accepts model-invented URLs or citation metadata as authoritative
  │
  ▼
7. Trade-off & Topology Communication (Subphase 8.5)
   - Details architectural fit, upstream/downstream integrations, and candidate alternatives
   - Explains non-functional trade-offs (consistency vs availability, operational complexity)
   - Returns validated `ExplainComponentResponse` with adjacent component navigation links
```

---

## 2. Component Directory Structure

| Module | File | Responsibility |
|---|---|---|
| `contracts/explain.ts` | `contracts/explain.ts` | Canonical API contract for `ExplainComponentRequest` and `ExplainComponentResponse`. |
| `validation/contracts.ts` | `validation/contracts.ts` | Zod validation schemas for explanation request and response payloads. |
| `generation/explain-prompt.ts` | `generation/explain-prompt.ts` | Natural-language query synthesizer and prompt builder for component explanation. |
| `generation/explainer.ts` | `generation/explainer.ts` | `ComponentExplainer` orchestrator managing context reuse, retrieval, LLM inference, and citation resolution. |
| `generation/types.ts` | `generation/types.ts` | Error hierarchy including `ComponentNotFoundError`. |
| `app/api/component/explain/route.ts` | Edge Route Handler | Cloudflare edge endpoint validating requests and mapping errors to canonical HTTP responses. |
| `components/architecture/ComponentInspector.tsx` | UI Component | Google Stitch-styled drawer rendering component details, citations, and deep literature analysis. |
| `components/architecture/ArchitectureWorkspace.tsx` | Screen Container | Integrates `ComponentInspector` with selected-component state and React Flow canvas. |
| `tests/explanation.test.ts` | Test Suite | 10 unit and integration tests validating the end-to-end explanation and citation pipeline. |

---

## 3. Subphase Implementation Summary

### 8.1 — Explanation Model
- Reuses the canonical domain models: `ArchitectureComponent`, `Architecture`, and `Citation`.
- Validates requests via `explainComponentRequestSchema` and responses via `explainComponentResponseSchema`.
- Keeps generated architecture data as immutable authority; explanations do not mutate canonical architecture state.

### 8.2 — Reuse Architecture Context (Fast-Path)
- Evaluates `canReuseArchitectureContext` based on a deterministic decision matrix:
  - If `forceGeneration: true` or custom `query` is non-empty: Bypasses fast-path unconditionally.
  - If `focus === 'all'`: Reuses context IF `description`, `rationale`, `tradeOffs` (≥1), and `alternatives` (≥1) are present; otherwise triggers retrieval + LLM.
  - If `focus === 'overview'` or default: Reuses context IF `description`, `rationale`, and (`tradeOffs` OR `alternatives`) are present; otherwise triggers retrieval + LLM.
  - If `focus === 'rationale'`: Reuses context IF `rationale` is non-empty; otherwise triggers retrieval + LLM.
  - If `focus === 'trade-offs'`: Reuses context IF `tradeOffs` (≥1); otherwise triggers retrieval + LLM.
  - If `focus === 'alternatives'`: Reuses context IF `alternatives` (≥1); otherwise triggers retrieval + LLM.
  - If `focus === 'failure-modes'`: Reuses context IF architecture contains ≥1 risk affecting this component; otherwise triggers retrieval + LLM.
- If reusable, `buildExplanationFromArchitectureContext` returns a structured technical synthesis immediately with zero remote API calls.
- Stale or invalid component selections throw `ComponentNotFoundError` mapped to HTTP 404 `RESOURCE_NOT_FOUND`.

### 8.3 — Retrieval-Backed Explanations
- `buildRetrievalQueryForComponent` constructs focused queries combining component typology, description, alternatives, architecture title, and user inquiries.
- Queries are bounded to 1950 characters.
- Reuses Phase 5 `SemanticRetriever` with topK=5 and minScore=0.5.
- Distinguishes empty search matches (returns 200 with evidence boundary disclosure note) from infrastructure failures (throws `SERVICE_UNAVAILABLE` 503).

### 8.4 — Citation Provenance & Resolution
- Maintains explicit distinction between three citation categories:
  1. **Freshly Hydrated Retrieval Citations**: Retrieved from D1 during the current request based on vector similarity search.
  2. **Inherited Architecture Citations**: Present in the architecture model snapshot from the initial generation phase.
  3. **Candidate Model Citation IDs**: Extracted from the model's JSON `citedIds` array or `[CITE:...]` tags.
- Precedence & Merging: `authoritativeCitationMap` merges architecture snapshot citations and freshly hydrated D1 citations. Freshly hydrated D1 records take precedence in case of ID conflict.
- Integrity Safeguards:
  - Model output never supplies authoritative citation metadata; all URLs, titles, authors, and snippets come solely from the authoritative pool.
  - Fabricated or ungrounded citation IDs are dropped safely.
  - In-text `[CITE:...]` tags for ungrounded citations are cleanly stripped from the response text.
  - Strictly **zero fallback citations** are fabricated when the model cites nothing.
  - Architecture-only citations cited by the model are preserved with authentic snapshot metadata, while fresh query limitations are still disclosed when active retrieval returns no matches.

### 8.5 — Trade-off Communication
- Explanations analyze why the component fits the specific system requirements.
- Candidate alternatives are compared objectively with technical rationales.
- Highlights architectural trade-offs (e.g. ACID serialization vs write availability, latency overheads, operational maintenance burdens).
- Links adjacent upstream and downstream components so users can traverse related system elements.

---

## 4. Strict Boundaries & Phase 9 Handoff

1. **No Conversational Q&A (Phase 9 Scope)**:
   - Phase 8 component explanations are focused strictly on the selected component within its architecture and literature context.
   - Conversational multi-turn questioning, dialogue history, and broad system-level inquiry belong to Phase 9 (`POST /api/qa`).
2. **Read-Only Architecture**:
   - Explanations and citation inspection do not mutate the architecture topology or graph layout coordinates.
3. **Zero-Cost Deployment**:
   - Production operations use Cloudflare Workers AI free tier, Vectorize, and D1 SQLite with bounded retrieval and fallback context reuse.
