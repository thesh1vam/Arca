-- ==============================================================================
-- Arca Phase 4.2.5 — Ingestion Mutual Exclusion Lease (Cloudflare D1 SQLite)
-- ==============================================================================
-- Dedicated table for distributed lease coordination to prevent overlapping
-- Arca CLI ingestion processes.
-- ==============================================================================

CREATE TABLE IF NOT EXISTS ingestion_locks (
  lock_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ingestion_locks_expires ON ingestion_locks(expires_at);
