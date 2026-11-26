-- ==============================================================================
-- Arca Phase 4.2.6.6 / 4.2.6.7 / 4.2.6.8 — Chunk Composite Primary Key & Identity Isolation
-- ==============================================================================
-- Transitions chunks table from single-column PRIMARY KEY (chunk_id) to composite
-- PRIMARY KEY (document_id, chunk_id).
--
-- Guarantees:
-- - Strict data preservation: Strict INSERT INTO without OR IGNORE fails visibly on conflicts
-- - Atomic transaction: Migration failure rolls back cleanly without leaving orphan tables
-- - Distinct documents can store identical canonical chunk IDs without collision
-- - A single document cannot contain duplicate canonical chunk IDs
-- - Preserves foreign key to documents(document_id) ON DELETE CASCADE
-- - Preserves all existing indexes and generation fencing columns
-- - SQLite 12-step table rebuild compliance: PRAGMA defer_foreign_keys = ON inside transaction,
--   and PRAGMA foreign_key_check verified before batch commit
--
-- DO NOT execute this migration directly against local or remote databases.
-- ==============================================================================

PRAGMA defer_foreign_keys = ON;

DROP TABLE IF EXISTS chunks_new;

CREATE TABLE chunks_new (
  chunk_id TEXT NOT NULL,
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
  generation INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (document_id, chunk_id),
  FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
);

-- Strict copy: Fails visibly on any constraint violation rather than silently discarding records
INSERT INTO chunks_new (
  chunk_id,
  document_id,
  source_id,
  source_title,
  section_title,
  section_hierarchy_json,
  page_number,
  topics_json,
  content,
  content_hash,
  token_count,
  char_count,
  embedding_model,
  vector_dimensions,
  ingested_at,
  generation
)
SELECT
  chunk_id,
  document_id,
  source_id,
  source_title,
  section_title,
  section_hierarchy_json,
  page_number,
  topics_json,
  content,
  content_hash,
  token_count,
  char_count,
  embedding_model,
  vector_dimensions,
  ingested_at,
  generation
FROM chunks;

DROP TABLE chunks;

ALTER TABLE chunks_new RENAME TO chunks;

CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(content_hash);
CREATE INDEX IF NOT EXISTS idx_chunks_doc_gen ON chunks(document_id, generation);

-- SQLite 12-step rebuild verification: enforce foreign keys natively before commit.
-- If any foreign-key violations exist, this assertion table check fails visibly,
-- preventing batch completion and triggering automatic transaction rollback.
DROP TABLE IF EXISTS _fk_check_assertion;
CREATE TABLE _fk_check_assertion (
  violations INTEGER CHECK(violations = 0)
);
INSERT INTO _fk_check_assertion (violations)
SELECT COUNT(*) FROM pragma_foreign_key_check('chunks');
DROP TABLE _fk_check_assertion;
