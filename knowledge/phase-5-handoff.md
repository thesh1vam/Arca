# Arca Semantic Retrieval — Phase 5 Implementation & Phase 6 Handoff

This document defines the interface boundary, query flow, Vectorize search specifications, D1 hydration, context budgeting, and integration handoff from Phase 5 (Semantic Retrieval) to Phase 6 (Architecture Generation).

---

## 1. Retrieval Flow Architecture

```
User Query (natural language string or structured RetrievalQuery)
  │
  ▼
1. Validation & Normalization (`SemanticRetriever.retrieve`)
   - Checks non-empty, whitespace-trimmed, max 2000 chars
   - Bounds topK (1..20), minScore (0..1)
  │
  ▼
2. Query Embedding (`EmbeddingProvider.generateEmbeddings`)
   - Cloudflare Workers AI model: `@cf/baai/bge-base-en-v1.5` (768 dimensions)
   - Dimension check: ensures vector length === 768
   - Value validation: asserts all vector components are finite numbers (no NaN / Inf)
  │
  ▼
3. Vector Retrieval (`VectorSearchProvider.search`)
   - Cloudflare Vectorize v2 query endpoint / binding
   - Returns top-K nearest-neighbor matches with cosine similarity scores
   - Handles empty matches and errors gracefully
  │
  ▼
4. Relational Hydration (`ChunkHydrationProvider.hydrateChunks`)
   - Parameterized SQL query to Cloudflare D1 SQLite (`chunks` INNER JOIN `documents`)
   - Strictly preserves initial vector match ranking order
   - Skips stale or missing D1 records gracefully without crashing or fabricating text
  │
  ▼
5. Context Construction (`constructRetrievalContext`)
   - Deduplication: filters out duplicate `contentHash` or `chunkId`
   - Thresholding & Filters: applies `minScore`, `filterSourceTypes`, and `filterTopics`
   - Source Diversity: limits chunks per source document (default: 2) in pass 1
   - Deferred Backfill: fills remaining token budget from deferred pool in pass 2
   - Budget Enforcement: deterministic ~4 chars/token approximation within `maxContextTokens`
   - Authentic Citations: constructs canonical `Citation` instances with authentic URLs & authors
  │
  ▼
Output: Strongly typed `RetrievalResult` (chunks, citations, tokens, source list)
```

---

## 2. Component Interfaces & Responsibilities

| Component | File | Responsibility |
|---|---|---|
| `SemanticRetriever` | `retrieval/retriever.ts` | Orchestrates end-to-end pipeline with dependency-injected providers. |
| `CloudflareVectorSearchProvider` | `retrieval/vector-search.ts` | Executes Vectorize v2 nearest-neighbor queries via Cloudflare REST API. |
| `MockVectorSearchProvider` | `retrieval/vector-search.ts` | Deterministic in-memory cosine similarity search for testing & offline use. |
| `D1ChunkHydrationProvider` | `retrieval/hydration.ts` | Queries D1 SQLite via parameterized `IN` clause and restores original rank. |
| `MockChunkHydrationProvider` | `retrieval/hydration.ts` | In-memory chunk repository for deterministic unit tests. |
| `constructRetrievalContext` | `retrieval/context.ts` | Deduplicates, filters, balances source diversity, and bounds token budget. |
| `retrievalQuerySchema` | `validation/retrieval.ts` | Runtime Zod validation for retrieval queries and options. |
| `retrievalResultSchema` | `validation/retrieval.ts` | Runtime Zod validation for final retrieval result payloads. |

---

## 3. Vectorize & D1 Integration Specifications

1. **Vectorize Filtering & Metadata Index Setup**:
   - Cloudflare Vectorize v2 natively supports exact property metadata filters (e.g. `sourceId`, `documentId`).
   - **Crucial Provisioning Requirement**: Cloudflare Vectorize requires metadata indexes to be explicitly created on the index before metadata filtering can be executed. Running queries with filters on unindexed metadata fields will be rejected by Cloudflare.
   - Setup procedure for live Cloudflare deployment before ingestion:
     ```bash
     # Create the 768-dim cosine Vectorize index
     npx wrangler vectorize create arca-knowledge-base --dimensions=768 --metric=cosine

     # Create metadata indexes for retrieval filtering
     npx wrangler vectorize create-metadata-index arca-knowledge-base --property-name=sourceId --type=string
     npx wrangler vectorize create-metadata-index arca-knowledge-base --property-name=documentId --type=string
     ```
   - In local and mock environments, metadata filtering is verified in-memory. In live environments, verify index status via `npx wrangler vectorize info arca-knowledge-base`.
   - Complex topic intersections and source typology exclusions are evaluated during D1 hydration and context construction, where full relational JSON columns (`topics_json`, `source_type`) are available.
2. **Rank Preservation**:
   - SQL `WHERE chunk_id IN (...)` produces nondeterministic row ordering in SQLite.
   - `mapRowsToHydratedChunks` builds an in-memory `Map<string, D1Row>` and iterates over the original `matches` array in descending score order, ensuring ranking order is strictly preserved.
3. **Resilience to Missing / Stale Chunks**:
   - If a vector ID exists in Vectorize but was purged or pruned in D1, the hydration provider logs or drops the entry without throwing an unhandled exception or fabricating synthetic filler content.
4. **Token Budget Approximation**:
   - Uses `tokenCount = chunk.tokenCount ?? Math.ceil(chunk.charCount / 4)`.
   - Bounded by `maxContextTokens` (default: 1500 tokens).
5. **Configurable Similarity Threshold (`minScore`)**:
   - `minScore` defaults to `0.5` (or configured per query, e.g. `0.65`).
   - This threshold is an operational heuristic to prune low-affinity vector candidates, not an empirically validated relevance cutoff. It must be tuned based on evaluation metrics in production.

---

## 4. Phase 6 Handoff (Architecture Generation)

Phase 6 will consume `SemanticRetriever` to ground distributed system synthesis:

```ts
import { SemanticRetriever } from '@/retrieval'
import { MockEmbeddingProvider } from '@/ingestion/embeddings'

// Initializing retriever in API route or edge service
const retriever = new SemanticRetriever({
  embeddingProvider,
  vectorSearchProvider,
  hydrationProvider,
})

// Querying grounding context for user requirements
const retrievalResult = await retriever.retrieve({
  query: 'High-throughput event streaming with partitioned append-only logs',
  topK: 5,
  minScore: 0.6,
  maxContextTokens: 1500,
})

// Passed to LLM prompt context:
// retrievalResult.chunks -> formatted context passages
// retrievalResult.citations -> attached to generated ArchitectureResponse
```
