-- ==============================================================================
-- Arca Phase 4.2.6.2 — Active Generation Fencing & Stale Worker Isolation
-- ==============================================================================
-- Extends documents and chunks tables with generation tracking to ensure only
-- the authoritative active generation published by an unexpired lease owner
-- is visible to retrieval and resilient against stale worker mutations.
-- ==============================================================================

ALTER TABLE documents ADD COLUMN active_generation INTEGER NOT NULL DEFAULT 1;
ALTER TABLE chunks ADD COLUMN generation INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_chunks_doc_gen ON chunks(document_id, generation);
CREATE INDEX IF NOT EXISTS idx_documents_active_gen ON documents(document_id, active_generation);
