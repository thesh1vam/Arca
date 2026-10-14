-- ==============================================================================
-- Arca Phase 4 — Initial Knowledge Base Schema (Cloudflare D1 SQLite)
-- ==============================================================================
-- Stores canonical document metadata, extracted and normalized chunks,
-- content-addressable hashes for deduplication, and provenance links.
--
-- Note: Vector representations are stored in Cloudflare Vectorize using the exact
-- same chunk_id as the primary key.
-- ==============================================================================

-- Documents Table: Tracks ingested source literature records
CREATE TABLE IF NOT EXISTS documents (
  document_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  title TEXT NOT NULL,
  canonical_url TEXT NOT NULL,
  publisher TEXT NOT NULL,
  source_type TEXT NOT NULL,
  topics_json TEXT NOT NULL,
  licensing_tier TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  ingestion_status TEXT NOT NULL DEFAULT 'pending',
  chunk_count INTEGER NOT NULL DEFAULT 0,
  ingested_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(ingestion_status);

-- Chunks Table: Text passages with structural heading hierarchy and citation provenance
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
  content_hash TEXT NOT NULL,
  token_count INTEGER,
  char_count INTEGER NOT NULL,
  embedding_model TEXT NOT NULL,
  vector_dimensions INTEGER NOT NULL,
  ingested_at INTEGER NOT NULL,
  FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
);

-- Query and deduplication performance indexes
CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(content_hash);
