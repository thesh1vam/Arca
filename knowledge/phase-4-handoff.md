# Arca Knowledge Base — Phase 4 Ingestion Pipeline Handoff

This document defines the interface boundary, metadata mapping, storage architecture, and resource constraints for transitioning Phase 3's curated knowledge catalogue into Phase 4's ingestion pipeline.

---

## 1. Pipeline Architecture (Target: Phase 4)

```
┌─────────────────────────────────┐
│ Phase 3 Curated Source Catalogue│  (ARCA_KNOWLEDGE_CATALOGUE)
└────────────────┬────────────────┘
                 │
                 ▼
┌─────────────────────────────────┐
│ 1. Source Acquisition & Extract │  Fetch Markdown / HTML / PDF -> Clean plain Markdown
└────────────────┬────────────────┘
                 │
                 ▼
┌─────────────────────────────────┐
│ 2. Heading-Aware Chunking       │  256–512 tokens with 10% overlap; preserve header paths
└────────────────┬────────────────┘
                 │
                 ▼
┌─────────────────────────────────┐
│ 3. Metadata & Provenance Stamp  │  Attach DocumentMetadata & ChunkMetadata (aligns with Citation)
└────────────────┬────────────────┘
                 │
        ┌────────┴────────┐
        ▼                 ▼
┌────────────────┐ ┌────────────────┐
│ 4. Workers AI  │ │ 5. Cloudflare  │
│ Embeddings     │ │ D1 Database    │
│ (bge-base-en)  │ │ (Metadata/Text)│
└───────┬────────┘ └────────────────┘
        │
        ▼
┌────────────────┐
│ 6. Cloudflare  │
│ Vectorize      │
│ (Dense Index)  │
└────────────────┘
```

---

## 2. Chunking Specifications & Traceability

1. **Heading-Aware Hierarchy**:
   - Each extracted chunk must record its section context in `sectionHierarchy` (e.g., `["Chapter 5: Replication", "Leaderless Replication", "Quorum Condition"]`).
   - The primary heading becomes `sectionTitle` (e.g., `"Quorum Condition"`).
2. **Chunk Size & Overlap**:
   - **Target token size**: 256 to 512 tokens.
   - **Overlap**: ~40 tokens (10%) to preserve semantic continuity across paragraph boundaries.
3. **Traceability to Canonical Citation**:
   - In `domain/citation.ts`, `Citation` requires:
     - `id`: Formatted as `chk-<sourceSlug>-<index>` (e.g. `chk-dynamo-0012`).
     - `sourceTitle`: Inherited from `KnowledgeSource.title`.
     - `documentId`: Foreign key to `DocumentMetadata.documentId`.
     - `chunkId`: Unique vector item identifier.
     - `sourceType`: Inherited from `KnowledgeSource.sourceType`.
     - `author`: Primary author string from `KnowledgeSource.authors`.
     - `section`: Set from `ChunkMetadata.sectionTitle`.
     - `snippet`: Extracted text passage (max 400 characters for user-facing UI citation cards).
     - `relevanceScore`: Computed dynamically at retrieval time by Vectorize cosine similarity.

---

## 3. Infrastructure & Cloudflare Zero-Cost Free-Quota Constraints

> [!WARNING]
> **Planning Assumptions Notice**: Free-tier quotas, neuron allowances, Vectorize vector/dimension capacities, and Workers AI model availability listed below are planning assumptions based on Cloudflare's published documentation during Phase 3 architecture design. They are **not** guaranteed permanent capacities and are subject to platform changes, regional availability, and quota adjustments. The Phase 4 implementation team must independently verify active Cloudflare limits and model catalog availability before executing any ingestion or indexing runs.

All Phase 4 designs plan to operate within Cloudflare's free-tier resource limits:

| Resource | Service | Cloudflare Free Limit (Planning Assumption) | Arca Planned Allocation & Budget |
|---|---|---|---|
| **Embeddings Generation** | Cloudflare Workers AI (`@cf/baai/bge-base-en-v1.5` or `@cf/baai/bge-small-en-v1.5`) | 10,000 Neurons/day free | Run ingestion in batched offline CLI scripts rather than per-request edge calls. Budget ~100–300 chunks per initial corpus. |
| **Vector Storage** | Cloudflare Vectorize | Up to 200,000 vectors / 30M dimensions stored free | A corpus of ~500 chunks with 768-dimension vectors consumes ~384k dimensions ($500 \times 768 = 384,000$, which is ~1.28% of 30M quota). |
| **Document/Chunk Storage** | Cloudflare D1 | 5 GB storage, 5M row reads/day, 100k writes/day free | Full text chunks and metadata stored in D1 SQLite tables (`documents`, `chunks`). |
| **Runtime Execution** | Cloudflare Workers (OpenNext) | 100,000 requests/day | Edge route handles query embedding and vector lookup in <50ms. |

---

## 4. Proposed D1 Schema (For Phase 4 Implementation)

```sql
-- D1 Schema Preview for Phase 4 (Do NOT implement in Phase 3)
CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  publisher TEXT NOT NULL,
  source_type TEXT NOT NULL,
  topics_json TEXT NOT NULL,
  licensing_tier TEXT NOT NULL,
  ingested_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_title TEXT NOT NULL,
  section_title TEXT,
  section_hierarchy_json TEXT,
  page_number INTEGER,
  topics_json TEXT NOT NULL,
  content TEXT NOT NULL,
  token_count INTEGER,
  char_count INTEGER NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(document_id)
);

CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
```

---

## 5. Explicit Assumptions & Unresolved Decisions

1. **Embedding Model Choice & Dimension Matching**:
   - Proposed model: `@cf/baai/bge-base-en-v1.5` (768 dimensions) via Workers AI. High semantic retrieval accuracy for technical domain text. 500 vectors × 768 dimensions = 384,000 dimensions (matches Vectorize index configuration dimension setting of 768).
   - Fallback model: `@cf/baai/bge-small-en-v1.5` (384 dimensions) if Vectorize dimension query budget needs optimization.
   - *Status*: Unverified assumption. Requires verification that `@cf/baai/bge-base-en-v1.5` remains active and supported on Workers AI at Phase 4 kickoff.
2. **Offline Ingestion & Rate Limiting (Planned Approach, Not Implemented)**:
   - Ingestion (fetching, parsing, chunking, embedding) will execute via a local Node/CLI npm script that connects to Cloudflare D1 and Vectorize via Wrangler bindings (`npx wrangler d1 execute`, `npx wrangler vectorize insert`).
   - Rate limiting, backoff, and daily neuron budget enforcement are planned design strategies for the ingestion script, not implemented functionality in Phase 3.
   - Edge Workers at runtime will strictly execute **read-only retrieval** (`query embedding` -> `Vectorize search` -> `D1 chunk hydration`).
   - No documents have been fetched, parsed, chunked, embedded, or stored in Phase 3.
3. **Third-Party Crawling Disqualification**:
   - Automated open-web crawling is rejected. Ingestion is strictly limited to the curated items in `ARCA_KNOWLEDGE_CATALOGUE` to prevent noisy, ungrounded search results.
