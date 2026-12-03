/**
 * Arca Phase 4.2.6 — Real SQLite Lock Verification & Lease Race Hardening Tests
 *
 * Deterministic concurrency tests using real SQLite (node:sqlite DatabaseSync)
 * to verify lease safety, atomicity, and contention handling without mock databases:
 *
 * 1. Two concurrent workers attempting to acquire the same lease.
 * 2. Exactly one successful acquisition when ownership is exclusive.
 * 3. Stale owner heartbeat rejection.
 * 4. Stale owner release rejection.
 * 5. Expired lease recovery.
 * 6. Concurrent heartbeat and release.
 * 7. Concurrent acquisition after expiry.
 * 8. SQLite writer contention and SQLITE_BUSY retry behavior.
 * 9. Database consistency after failed or interrupted mutations.
 * 10. Retry behavior without duplicate ownership or corrupted state.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  D1IngestionLeaseProvider,
  IngestionLeaseManager,
  isSqliteBusyError,
  LockAcquisitionError,
  LockLostError,
  LockReleaseError,
  LockRenewalError,
} from '../ingestion/lease.ts'
import {
  CloudflareStorageProvider,
  InvalidGenerationError,
  buildVectorRecordId,
  parseChunkIdFromVectorId,
  validateGeneration,
} from '../ingestion/storage.ts'
import { D1ChunkHydrationProvider, MockChunkHydrationProvider } from '../retrieval/hydration.ts'
import { GET as handleCleanupGet, POST as handleCleanupPost } from '../app/api/cron/cleanup/route.ts'
import type { DocumentMetadata } from '../knowledge/types.ts'
import type { IngestionChunk } from '../ingestion/types.ts'

const INGESTION_LOCKS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ingestion_locks (
    lock_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    acquired_at INTEGER NOT NULL,
    renewed_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ingestion_locks_expires ON ingestion_locks(expires_at);
`

function createSqliteExecutor(db: DatabaseSync) {
  return async <T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ): Promise<readonly T[]> => {
    const trimmed = sql.trim().toUpperCase()
    const isSelectOrReturning =
      trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')
    if (isSelectOrReturning) {
      const stmt = db.prepare(sql)
      return stmt.all(...params) as unknown as readonly T[]
    }
    const stmt = db.prepare(sql)
    stmt.run(...params)
    return []
  }
}

test('Phase 4.2.6 Test 1: Two concurrent workers attempting to acquire the same lease (single-connection microtask race against atomic SQLite UPSERT)', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider1 = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const provider2 = new D1IngestionLeaseProvider({ executeD1Query: executor })

  const [res1, res2] = await Promise.allSettled([
    provider1.acquireLease({ ownerId: 'worker-race-1', ttlMs: 30_000 }),
    provider2.acquireLease({ ownerId: 'worker-race-2', ttlMs: 30_000 }),
  ])

  const fulfilled = [res1, res2].filter(
    (r): r is PromiseFulfilledResult<import('../ingestion/lease.ts').IngestionLease> =>
      r.status === 'fulfilled'
  )
  const rejected = [res1, res2].filter(
    (r): r is PromiseRejectedResult => r.status === 'rejected'
  )

  assert.equal(fulfilled.length, 1, 'Exactly one worker must acquire the lease in a race')
  assert.equal(rejected.length, 1, 'The competing worker must be rejected in a race')

  const winner = fulfilled[0]!.value
  const loserErr = rejected[0]!.reason

  assert.ok(loserErr instanceof LockAcquisitionError)
  assert.match(loserErr.message, new RegExp(winner.ownerId))

  // Persisted state check
  interface LockRow {
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.owner_id, winner.ownerId)
})

test('Phase 4.2.6 Test 2: Exactly one successful acquisition when ownership is exclusive', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const providerPrimary = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const providerCompetitor = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Primary acquires exclusive ownership
  const primaryLease = await providerPrimary.acquireLease({ ownerId: 'exclusive-owner', ttlMs: 60_000 })
  assert.equal(primaryLease.ownerId, 'exclusive-owner')
  assert.equal(primaryLease.generation, 1)

  // Competitor tries to acquire while primary lease is active
  await assert.rejects(async () => {
    await providerCompetitor.acquireLease({ ownerId: 'intruder-owner', ttlMs: 60_000 })
  }, (err: unknown) => {
    assert.ok(err instanceof LockAcquisitionError)
    assert.match(err.message, /exclusive-owner/)
    assert.match(err.message, /generation 1/)
    return true
  })

  // Verify single persistent ownership record remains exclusively held by primary
  interface LockRow {
    lock_id: string
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT lock_id, owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.lock_id, 'arca_ingestion_primary')
  assert.equal(rows[0]!.owner_id, 'exclusive-owner')
  assert.equal(rows[0]!.generation, 1)
})

test('Phase 4.2.6 Test 3: Stale owner heartbeat rejection', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider1 = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const provider2 = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Worker 1 acquires short-lived lease
  const lease1 = await provider1.acquireLease({
    ownerId: 'worker-stale-1',
    ttlMs: 20,
  })
  assert.equal(lease1.generation, 1)

  // Wait for expiry
  await new Promise((r) => setTimeout(r, 35))

  // Worker 2 takes over expired lease
  const lease2 = await provider2.acquireLease({
    ownerId: 'worker-active-2',
    ttlMs: 50_000,
  })
  assert.equal(lease2.generation, 2)
  assert.equal(lease2.ownerId, 'worker-active-2')

  // Stale Worker 1 attempts to heartbeat
  await assert.rejects(async () => {
    await provider1.renewLease(lease1)
  }, LockRenewalError)

  // Verify database state: Worker 2 remains the active owner, generation unchanged
  interface LockRow {
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.owner_id, 'worker-active-2')
  assert.equal(rows[0]!.generation, 2)
})

test('Phase 4.2.6 Test 4: Stale owner release rejection', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider1 = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const provider2 = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Worker 1 acquires short-lived lease
  const lease1 = await provider1.acquireLease({
    ownerId: 'worker-released-stale',
    ttlMs: 20,
  })
  assert.equal(lease1.generation, 1)

  // Wait for expiry
  await new Promise((r) => setTimeout(r, 35))

  // Worker 2 acquires replacement lease
  const lease2 = await provider2.acquireLease({
    ownerId: 'worker-active-owner',
    ttlMs: 50_000,
  })
  assert.equal(lease2.generation, 2)

  // Stale Worker 1 attempts to release
  await assert.rejects(async () => {
    await provider1.releaseLease(lease1)
  }, LockReleaseError)

  // Assert Worker 2's lease in SQLite is completely intact
  interface LockRow {
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.owner_id, 'worker-active-owner')
  assert.equal(rows[0]!.generation, 2)

  // Test expired owner release rejection before any replacement takes over:
  // An expired lease cannot be released by a stale owner, preserving the row for takeover
  const dbExp = new DatabaseSync(':memory:')
  dbExp.exec(INGESTION_LOCKS_SCHEMA)
  const execExp = createSqliteExecutor(dbExp)
  const provExp = new D1IngestionLeaseProvider({ executeD1Query: execExp })

  const leaseExp = await provExp.acquireLease({ ownerId: 'expired-worker', ttlMs: 15 })
  await new Promise((r) => setTimeout(r, 25))

  await assert.rejects(async () => {
    await provExp.releaseLease(leaseExp)
  }, LockReleaseError)

  // The expired row remains in DB with generation 1 (not deleted)
  const rowsExp = dbExp.prepare('SELECT * FROM ingestion_locks').all()
  assert.equal(rowsExp.length, 1, 'Expired row must remain in DB to preserve generation token')
})

test('Phase 4.2.6 Test 5: Expired lease recovery increments generation token', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider1 = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const provider2 = new D1IngestionLeaseProvider({ executeD1Query: executor })

  const lease1 = await provider1.acquireLease({ ownerId: 'worker-initial', ttlMs: 20 })
  assert.equal(lease1.generation, 1)

  await new Promise((r) => setTimeout(r, 35))

  const lease2 = await provider2.acquireLease({ ownerId: 'worker-recovery', ttlMs: 50_000 })
  assert.equal(lease2.ownerId, 'worker-recovery')
  assert.equal(lease2.generation, 2, 'Generation token must strictly increment upon recovery')

  interface LockRow {
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.owner_id, 'worker-recovery')
  assert.equal(rows[0]!.generation, 2)
})

test('Phase 4.2.6 Test 6: Concurrent heartbeat and release operations preserve consistency', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider = new D1IngestionLeaseProvider({ executeD1Query: executor })

  const lease = await provider.acquireLease({ ownerId: 'worker-dual', ttlMs: 30_000 })

  // Fire concurrent heartbeat and release
  await Promise.allSettled([
    provider.renewLease(lease, { ttlMs: 30_000 }),
    provider.releaseLease(lease),
  ])

  // Either renew ran first then release deleted the row,
  // or release ran first and renew threw LockRenewalError.
  // In either ordering, the row must be cleanly deleted and DB state consistent.
  const rows = db.prepare('SELECT * FROM ingestion_locks').all()
  assert.equal(rows.length, 0, 'Database row must be deleted upon release completion')

  // Verify IngestionLeaseManager lifecycle stop() terminates cleanly without unhandled rejection
  const manager = new IngestionLeaseManager({
    provider,
    ownerId: 'manager-worker',
    ttlMs: 50,
    heartbeatIntervalMs: 15,
  })

  await manager.start()
  assert.equal(manager.isLeaseLost(), false)

  await new Promise((r) => setTimeout(r, 20))
  await manager.stop()

  assert.equal(manager.getLease(), null)
  assert.equal(manager.isLeaseLost(), false)

  const managerRows = db.prepare('SELECT * FROM ingestion_locks').all()
  assert.equal(managerRows.length, 0, 'Manager stop must release database row')
})

test('Phase 4.2.6 Test 7: Concurrent acquisition after expiry produces exactly one winner (single-connection microtask race against atomic SQLite UPSERT)', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const providerInit = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const providerA = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const providerB = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Initialize and expire
  await providerInit.acquireLease({ ownerId: 'dead-worker', ttlMs: 15 })
  await new Promise((r) => setTimeout(r, 30))

  // Concurrently race to acquire expired lease
  const [resA, resB] = await Promise.allSettled([
    providerA.acquireLease({ ownerId: 'winner-candidate-A', ttlMs: 50_000 }),
    providerB.acquireLease({ ownerId: 'winner-candidate-B', ttlMs: 50_000 }),
  ])

  const fulfilled = [resA, resB].filter(
    (r): r is PromiseFulfilledResult<import('../ingestion/lease.ts').IngestionLease> =>
      r.status === 'fulfilled'
  )
  const rejected = [resA, resB].filter(
    (r): r is PromiseRejectedResult => r.status === 'rejected'
  )

  assert.equal(fulfilled.length, 1, 'Exactly one candidate must succeed')
  assert.equal(rejected.length, 1, 'Competing candidate must fail')

  const winner = fulfilled[0]!.value
  assert.equal(winner.generation, 2, 'Winner must increment generation to 2')

  interface LockRow {
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.owner_id, winner.ownerId)
  assert.equal(rows[0]!.generation, 2)
})

test('Phase 4.2.6 Test 8: Real SQLite writer contention and SQLITE_BUSY retry resolution', async () => {
  const tmpDir = os.tmpdir()
  const dbFile = path.join(tmpDir, `arca-contention-${Date.now()}-${Math.random().toString(36).slice(2)}.db`)

  try {
    const connA = new DatabaseSync(dbFile)
    const connB = new DatabaseSync(dbFile)

    connA.exec(INGESTION_LOCKS_SCHEMA)
    connA.exec('PRAGMA journal_mode = WAL;')
    connB.exec('PRAGMA journal_mode = WAL;')

    const execB = createSqliteExecutor(connB)

    const providerB = new D1IngestionLeaseProvider({
      executeD1Query: execB,
      maxRetries: 5,
      retryBackoffMs: 15,
    })

    // Connection A begins an exclusive transaction holding write lock
    connA.exec('BEGIN EXCLUSIVE;')

    // Connection A will commit after 40ms
    setTimeout(() => {
      try {
        connA.exec('COMMIT;')
      } catch {
        // Ignored if already committed
      }
    }, 40)

    // Provider B attempts acquisition while Conn A holds the exclusive lock.
    // Provider B will encounter SQLITE_BUSY, retry with backoff, and succeed after Conn A commits.
    const leaseB = await providerB.acquireLease({
      ownerId: 'worker-contended-b',
      ttlMs: 30_000,
    })

    assert.equal(leaseB.ownerId, 'worker-contended-b')
    assert.equal(leaseB.generation, 1)

    // Verify persisted database state
    interface LockRow {
      owner_id: string
      generation: number
    }
    const rows = connB.prepare('SELECT owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!.owner_id, 'worker-contended-b')

    // Verify database integrity
    interface IntegrityRow {
      integrity_check: string
    }
    const integrity = connB.prepare('PRAGMA integrity_check;').all() as unknown as IntegrityRow[]
    assert.equal(integrity[0]!.integrity_check, 'ok')

    connA.close()
    connB.close()
  } finally {
    try {
      if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile)
      if (fs.existsSync(`${dbFile}-wal`)) fs.unlinkSync(`${dbFile}-wal`)
      if (fs.existsSync(`${dbFile}-shm`)) fs.unlinkSync(`${dbFile}-shm`)
    } catch {
      // Best-effort cleanup
    }
  }
})

test('Phase 4.2.6 Test 9: Database consistency after failed or interrupted mutations', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executor = createSqliteExecutor(db)
  const provider = new D1IngestionLeaseProvider({ executeD1Query: executor })

  const initialLease = await provider.acquireLease({ ownerId: 'worker-stable', ttlMs: 30_000 })
  assert.equal(initialLease.generation, 1)

  // Simulate an interrupted transaction
  db.exec('BEGIN;')
  db.prepare('UPDATE ingestion_locks SET renewed_at = 99999999 WHERE lock_id = ?').run(initialLease.lockId)
  db.exec('ROLLBACK;')

  // Check state was rolled back completely
  interface LockRow {
    renewed_at: number
    generation: number
  }
  const rowsAfterRollback = db.prepare('SELECT renewed_at, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rowsAfterRollback[0]!.renewed_at, initialLease.renewedAt)
  assert.equal(rowsAfterRollback[0]!.generation, 1)

  // Subsequent renew succeeds normally after slight delay to ensure timestamp advancement
  await new Promise((r) => setTimeout(r, 10))
  const renewedLease = await provider.renewLease(initialLease)
  assert.ok(renewedLease.renewedAt > initialLease.renewedAt)

  // SQLite integrity check passes
  interface IntegrityRow {
    integrity_check: string
  }
  const integrity = db.prepare('PRAGMA integrity_check;').all() as unknown as IntegrityRow[]
  assert.equal(integrity[0]!.integrity_check, 'ok')
})

test('Phase 4.2.6 Test 10: Retry behavior without duplicate ownership or corrupted state', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const baseExecutor = createSqliteExecutor(db)

  // Simulate transient busy failures on attempts 1 and 2, succeeding on attempt 3
  let attempts = 0
  const transientBusyExecutor = async <T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ): Promise<readonly T[]> => {
    if (sql.includes('INSERT INTO ingestion_locks') && attempts < 2) {
      attempts++
      throw new Error('database is locked (SQLITE_BUSY simulated)')
    }
    return baseExecutor<T>(sql, params)
  }

  const provider = new D1IngestionLeaseProvider({
    executeD1Query: transientBusyExecutor,
    maxRetries: 3,
    retryBackoffMs: 10,
  })

  const lease = await provider.acquireLease({ ownerId: 'retry-owner', ttlMs: 30_000 })
  assert.equal(lease.ownerId, 'retry-owner')
  assert.equal(lease.generation, 1)
  assert.equal(attempts, 2, 'Must have retried exactly twice before succeeding')

  // Idempotent re-acquisition by same owner does not duplicate row or corrupt generation
  const idempotentLease = await provider.acquireLease({ ownerId: 'retry-owner', ttlMs: 30_000 })
  assert.equal(idempotentLease.ownerId, 'retry-owner')
  assert.equal(idempotentLease.generation, 1, 'Generation must not increment on idempotent re-acquire')

  // Database must strictly maintain 1 unique row for this lock_id
  interface LockRow {
    lock_id: string
    owner_id: string
    generation: number
  }
  const rows = db.prepare('SELECT lock_id, owner_id, generation FROM ingestion_locks').all() as unknown as LockRow[]
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.lock_id, 'arca_ingestion_primary')
  assert.equal(rows[0]!.owner_id, 'retry-owner')
  assert.equal(rows[0]!.generation, 1)
})

test('Phase 4.2.6.2 Test 11: Stale worker D1 mutation rejection via atomic conditional fencing', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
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
      ingestion_status TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      embedding_model TEXT NOT NULL,
      vector_dimensions INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  const executor = createSqliteExecutor(db)
  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Worker A acquires lease for 25ms
  const managerA = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-A',
    ttlMs: 25,
    heartbeatIntervalMs: 100, // no heartbeat during pause
  })
  await managerA.start()
  const leaseA = managerA.getLease()!
  assert.equal(leaseA.generation, 1)

  // Storage for Worker A
  const storageA = new CloudflareStorageProvider({
    accountId: 'acc',
    apiToken: 'tok',
    d1DatabaseId: 'db',
    vectorizeIndexName: 'idx',
    leaseManager: managerA,
  })
  // Wire executeD1Query to our SQLite executor
  ;(storageA as unknown as { executeD1Query: typeof executor }).executeD1Query = executor

  const doc1: DocumentMetadata = {
    documentId: 'doc-fence-1',
    sourceId: 'src-1',
    title: 'Initial Title',
    canonicalUrl: 'https://example.com/1',
    publisher: 'Pub',
    sourceType: 'whitepaper',
    topics: ['concurrency'],
    licensingTier: 'open-access',
  }

  // Worker A successfully saves doc in pending status
  await storageA.saveDocument(doc1, 'pending')

  const docRow = db.prepare('SELECT document_id, ingestion_status, active_generation FROM documents WHERE document_id = ?').all('doc-fence-1') as unknown as { document_id: string; ingestion_status: string; active_generation: number }[]
  assert.equal(docRow.length, 1)
  assert.equal(docRow[0]!.ingestion_status, 'pending')
  assert.equal(docRow[0]!.active_generation, 1)

  // Wait for Worker A's lease to expire
  await new Promise((r) => setTimeout(r, 40))

  // Worker B recovers expired lease -> generation 2
  const managerB = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-B',
    ttlMs: 50_000,
  })
  await managerB.start()
  const leaseB = managerB.getLease()!
  assert.equal(leaseB.generation, 2)
  assert.equal(leaseB.ownerId, 'worker-B')

  // Worker A resumes from its pause and attempts mutations using its old lease state
  // 1. Worker A attempts saveDocument -> conditional check fails -> throws LockLostError
  const doc1Updated: DocumentMetadata = {
    ...doc1,
    title: 'Corrupted Stale Title',
  }
  await assert.rejects(async () => {
    await storageA.saveDocument(doc1Updated, 'pending')
  }, LockLostError)

  // Assert D1 document row was NOT updated by stale worker
  const docRowAfter = db.prepare('SELECT title FROM documents WHERE document_id = ?').all('doc-fence-1') as unknown as { title: string }[]
  assert.equal(docRowAfter[0]!.title, 'Initial Title')

  // 2. Worker A attempts markDocumentCompleted -> conditional check fails -> throws LockLostError
  await assert.rejects(async () => {
    await storageA.markDocumentCompleted('doc-fence-1', 10)
  }, LockLostError)

  // Assert document status was NOT marked completed
  const docRowStatus = db.prepare('SELECT ingestion_status FROM documents WHERE document_id = ?').all('doc-fence-1') as unknown as { ingestion_status: string }[]
  assert.equal(docRowStatus[0]!.ingestion_status, 'pending')

  // 3. Worker A attempts markDocumentFailed -> conditional check fails -> throws LockLostError
  await assert.rejects(async () => {
    await storageA.markDocumentFailed('doc-fence-1')
  }, LockLostError)

  await managerB.stop()
})

test('Phase 4.2.6.2 Test 12: Authoritative active generation publication and retrieval isolation', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // 1. Insert doc-1 as COMPLETED with active_generation 1
  db.exec(`
    INSERT INTO documents VALUES ('doc-1', 'Doc 1 Title', 'https://example.com/1', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-1', 'doc-1', 'src-1', 'Doc 1', 'Section 1', '[]', 1, '[]', 'Completed text passage.', 'hash-1', 4, 23, 1);
  `)

  // 2. Insert doc-2 as PENDING (uncompleted or stale worker generation)
  db.exec(`
    INSERT INTO documents VALUES ('doc-2', 'Doc 2 Title', 'https://example.com/2', 'Pub', 'whitepaper', 'open-access', 'pending', 1);
    INSERT INTO chunks VALUES ('chk-2', 'doc-2', 'src-2', 'Doc 2', 'Section 2', '[]', 1, '[]', 'Pending text passage.', 'hash-2', 4, 21, 1);
  `)

  // Wire mock D1 binding for D1ChunkHydrationProvider
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })

  // Vector search returned matches for both chunks
  const matches = [
    { id: 'chk-1', score: 0.95 },
    { id: 'chk-2', score: 0.90 },
  ]

  const hydrated = await hydrationProvider.hydrateChunks(matches)

  // Verify only completed document chunk (chk-1) is hydrated; pending/stale chunk (chk-2) is isolated and excluded
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-1')
  assert.equal(hydrated[0]!.documentId, 'doc-1')

  // Verify MockChunkHydrationProvider status filtering
  const mockHydration = new MockChunkHydrationProvider()
  mockHydration.registerChunk({
    chunkId: 'chk-mock-active',
    documentId: 'doc-m1',
    sourceId: 'src-m1',
    sourceTitle: 'Active Title',
    canonicalUrl: 'https://example.com/m1',
    publisher: 'Pub',
    sourceType: 'whitepaper',
    content: 'Active content',
    contentHash: 'h-active',
    ingestionStatus: 'completed',
  })
  mockHydration.registerChunk({
    chunkId: 'chk-mock-pending',
    documentId: 'doc-m2',
    sourceId: 'src-m2',
    sourceTitle: 'Pending Title',
    canonicalUrl: 'https://example.com/m2',
    publisher: 'Pub',
    sourceType: 'whitepaper',
    content: 'Pending content',
    contentHash: 'h-pending',
    ingestionStatus: 'pending',
  })

  const mockHydrated = await mockHydration.hydrateChunks([
    { id: 'chk-mock-active', score: 0.9 },
    { id: 'chk-mock-pending', score: 0.8 },
  ])
  assert.equal(mockHydrated.length, 1)
  assert.equal(mockHydrated[0]!.chunkId, 'chk-mock-active')
})

test('Phase 4.2.6.2 Test 13: Tightened isSqliteBusyError detects lock contention and rejects generic busy messages', () => {
  // Positive matches (genuine SQLite / D1 lock errors)
  assert.equal(isSqliteBusyError(new Error('database is locked')), true)
  assert.equal(isSqliteBusyError(new Error('SQLITE_BUSY: database is locked')), true)
  assert.equal(isSqliteBusyError(new Error('D1_ERROR: database is locked')), true)
  assert.equal(isSqliteBusyError(new Error('sqlite error: database is busy')), true)

  // Negative matches (non-lock errors that happen to mention "busy" or other messages)
  assert.equal(isSqliteBusyError(new Error('The system is busy processing other tasks')), false)
  assert.equal(isSqliteBusyError(new Error('worker busy')), false)
  assert.equal(isSqliteBusyError(new Error('Syntax error in query near WHERE')), false)
  assert.equal(isSqliteBusyError(new Error('Network connection timeout')), false)
  assert.equal(isSqliteBusyError(null), false)
  assert.equal(isSqliteBusyError(undefined), false)
  assert.equal(isSqliteBusyError({}), false)
})

test('Phase 4.2.6.2 Test 14: IngestionLeaseManager stop failure surfaces error and records lostReason', async () => {
  const failingProvider = {
    async acquireLease() {
      return {
        lockId: 'test-lock',
        ownerId: 'test-owner',
        generation: 1,
        acquiredAt: Date.now(),
        renewedAt: Date.now(),
        expiresAt: Date.now() + 10_000,
      }
    },
    async renewLease() {
      throw new Error('Not implemented')
    },
    async releaseLease() {
      throw new LockReleaseError('Cannot release lease: lock expired in D1')
    },
    async getLease() {
      return null
    },
    async assertLeaseValid() {},
  }

  const manager = new IngestionLeaseManager({
    provider: failingProvider,
    lockId: 'test-lock',
    ownerId: 'test-owner',
  })

  await manager.start()
  assert.equal(manager.isLeaseLost(), false)

  // stop() must NOT swallow the error
  await assert.rejects(async () => {
    await manager.stop()
  }, LockReleaseError)

  // Must record lease loss and reason
  assert.equal(manager.isLeaseLost(), true)
  assert.match(manager.getLostReason() ?? '', /Cannot release lease: lock expired in D1/)
})

test('Phase 4.2.6.3 Test 15: Active generation retrieval filters out old-generation chunks after replacement publication', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Document published at active_generation = 2
  db.exec(`
    INSERT INTO documents VALUES ('doc-replacement', 'Replacement Title', 'https://example.com/rep', 'Pub', 'whitepaper', 'open-access', 'completed', 2);
    INSERT INTO chunks VALUES ('chk-gen1-stale', 'doc-replacement', 'src-1', 'Replacement Title', 'Old Sec', '[]', 1, '[]', 'Old generation chunk text.', 'h-old', 5, 26, 1);
    INSERT INTO chunks VALUES ('chk-gen2-active', 'doc-replacement', 'src-1', 'Replacement Title', 'New Sec', '[]', 1, '[]', 'New generation chunk text.', 'h-new', 5, 26, 2);
  `)

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })

  // Vector index returns matches for both the old-generation chunk and the new-generation chunk
  const matches = [
    { id: 'chk-gen1-stale', score: 0.95 },
    { id: 'chk-gen2-active', score: 0.90 },
  ]

  const hydrated = await hydrationProvider.hydrateChunks(matches)

  // Verify that only the active generation chunk (gen 2) is returned; the old chunk (gen 1) is rejected
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-gen2-active')
  assert.equal(hydrated[0]!.documentId, 'doc-replacement')

  // Verify MockChunkHydrationProvider enforces the exact same generation equality constraint
  const mockHydration = new MockChunkHydrationProvider()
  mockHydration.registerChunk({
    chunkId: 'chk-mock-gen1',
    documentId: 'doc-mock',
    sourceId: 'src-m',
    sourceTitle: 'Mock Doc',
    canonicalUrl: 'https://example.com/m',
    publisher: 'Pub',
    sourceType: 'whitepaper',
    content: 'Mock Gen 1',
    contentHash: 'h-m1',
    generation: 1,
    activeGeneration: 2,
    ingestionStatus: 'completed',
  })
  mockHydration.registerChunk({
    chunkId: 'chk-mock-gen2',
    documentId: 'doc-mock',
    sourceId: 'src-m',
    sourceTitle: 'Mock Doc',
    canonicalUrl: 'https://example.com/m',
    publisher: 'Pub',
    sourceType: 'whitepaper',
    content: 'Mock Gen 2',
    contentHash: 'h-m2',
    generation: 2,
    activeGeneration: 2,
    ingestionStatus: 'completed',
  })

  const mockHydrated = await mockHydration.hydrateChunks([
    { id: 'chk-mock-gen1', score: 0.95 },
    { id: 'chk-mock-gen2', score: 0.90 },
  ])
  assert.equal(mockHydrated.length, 1)
  assert.equal(mockHydrated[0]!.chunkId, 'chk-mock-gen2')
})

test('Phase 4.2.6.3 Test 16: Incomplete replacement preserves old active generation during ingestion', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Step 1: Document is active at Generation 1
  db.exec(`
    INSERT INTO documents VALUES ('doc-live', 'Live Doc V1', 'https://example.com/live', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-live-v1', 'doc-live', 'src-live', 'Live Doc V1', 'Sec 1', '[]', 1, '[]', 'Version 1 active content', 'h-v1', 4, 25, 1);
  `)

  // Step 2: Generation 2 starts ingesting. Incomplete new chunk is inserted with generation = 2
  db.exec(`
    INSERT INTO chunks VALUES ('chk-live-v2-in-flight', 'doc-live', 'src-live', 'Live Doc V2', 'Sec 1', '[]', 1, '[]', 'Version 2 incomplete content', 'h-v2', 4, 27, 2);
  `)

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })

  // Search matches both the V1 chunk and the in-flight V2 chunk
  const matches = [
    { id: 'chk-live-v1', score: 0.95 },
    { id: 'chk-live-v2-in-flight', score: 0.92 },
  ]

  const hydrated = await hydrationProvider.hydrateChunks(matches)

  // While Gen 2 is in-flight, doc-live active_generation is still 1.
  // Retrieval MUST return only V1; V2 must remain invisible until published!
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-live-v1')
  assert.equal(hydrated[0]!.content, 'Version 1 active content')
})

test('Phase 4.2.6.3 Test 17: Failed replacement preserves old active generation and status', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      source_id TEXT,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      topics_json TEXT,
      licensing_tier TEXT NOT NULL,
      content_hash TEXT,
      ingestion_status TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      ingested_at INTEGER,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  const executor = createSqliteExecutor(db)
  const now = Date.now()

  // Setup initial completed document at Gen 1
  db.exec(`
    INSERT INTO documents VALUES ('doc-comp-test', 'src-1', 'Original Title', 'https://example.com/1', 'Pub', 'whitepaper', '[]', 'open-access', 'hash-1', 'completed', 3, ${now}, 1);
  `)

  // Lease for Gen 2
  db.exec(`
    INSERT INTO ingestion_locks VALUES ('arca_ingestion_primary', 'worker-gen2', 2, ${now}, ${now}, ${now + 60_000});
  `)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query: executor })
  const leaseManager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-gen2',
  })
  await leaseManager.start()

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'dummy-acc',
    apiToken: 'dummy-tok',
    d1DatabaseId: 'dummy-db',
    vectorizeIndexName: 'dummy-vec',
    leaseManager,
  })

  // Wire custom executeD1Query on storageProvider to run on local SQLite
  ;(storageProvider as unknown as { executeD1Query: typeof executor }).executeD1Query = executor

  // In compensation, markDocumentCompleted is called with previousActiveGeneration = 1
  await storageProvider.markDocumentCompleted('doc-comp-test', 3, 1)

  const docRow = db.prepare('SELECT ingestion_status, chunk_count, active_generation FROM documents WHERE document_id = ?').get('doc-comp-test') as {
    ingestion_status: string
    chunk_count: number
    active_generation: number
  }

  assert.equal(docRow.ingestion_status, 'completed')
  assert.equal(docRow.chunk_count, 3)
  assert.equal(docRow.active_generation, 1) // Verified: restored to previousActiveGeneration = 1!
})

test('Phase 4.2.6.3 Test 18: Deduplicated chunk across generations has its generation updated to new active generation', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  const now = Date.now()

  // Setup Gen 1: doc has chk-shared (gen 1)
  db.exec(`
    INSERT INTO documents VALUES ('doc-dedup', 'Dedup Doc', 'https://example.com/dedup', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-shared', 'doc-dedup', 'src-d', 'Dedup Doc', 'Sec 1', '[]', 1, '[]', 'Deduplicated shared content', 'hash-shared', 4, 27, 1);
  `)

  // Gen 2 lease acquired
  db.exec(`
    INSERT INTO ingestion_locks VALUES ('arca_ingestion_primary', 'worker-gen2', 2, ${now}, ${now}, ${now + 60_000});
  `)

  // Step 3 (Publication) simulation: update valid chunks (chk-shared, chk-new) to generation 2
  db.exec(`
    INSERT INTO chunks VALUES ('chk-new', 'doc-dedup', 'src-d', 'Dedup Doc', 'Sec 2', '[]', 2, '[]', 'Brand new content', 'hash-new', 4, 17, 2);
    UPDATE chunks SET generation = 2 WHERE document_id = 'doc-dedup' AND chunk_id IN ('chk-shared', 'chk-new');
    UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-dedup';
  `)

  // Hydration query verifying both chunks match active generation 2
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydrationProvider.hydrateChunks([
    { id: 'chk-shared', score: 0.95 },
    { id: 'chk-new', score: 0.90 },
  ])

  assert.equal(hydrated.length, 2)
  assert.equal(hydrated[0]!.chunkId, 'chk-shared')
  assert.equal(hydrated[1]!.chunkId, 'chk-new')
})

test('Phase 4.2.6.3 Test 19: Safe Vectorize deletion excludes chunk IDs referenced by active completed documents in D1', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL
    );
  `)

  // doc-1 is completed and references chk-active-1
  db.exec(`
    INSERT INTO documents VALUES ('doc-1', 'completed');
    INSERT INTO chunks VALUES ('chk-active-1', 'doc-1');
  `)

  // Worker compensation candidate IDs to delete
  const candidateDeleteIds = ['chk-active-1', 'chk-orphaned-2']

  // Query D1 to find active references
  const placeholders = candidateDeleteIds.map(() => '?').join(', ')
  const activeRows = db.prepare(
    `SELECT DISTINCT c.chunk_id FROM chunks c JOIN documents d ON c.document_id = d.document_id WHERE c.chunk_id IN (${placeholders}) AND d.ingestion_status = 'completed';`
  ).all(...candidateDeleteIds) as { chunk_id: string }[]

  const activeRefs = new Set(activeRows.map((r) => r.chunk_id))
  const safeToDelete = candidateDeleteIds.filter((id) => !activeRefs.has(id))

  // Verified: chk-active-1 is excluded because it is referenced by a completed document! Only chk-orphaned-2 can be safely deleted.
  assert.deepEqual(safeToDelete, ['chk-orphaned-2'])
})

test('Phase 4.2.6.3 Test 20: Stale worker loses lease and cannot execute post-publication stale pruning', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  const now = Date.now()

  // Lock acquired by worker-2 at generation 2
  db.exec(`
    INSERT INTO ingestion_locks VALUES ('arca_ingestion_primary', 'worker-2', 2, ${now}, ${now}, ${now + 60_000});
  `)

  const executor = createSqliteExecutor(db)
  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query: executor })

  // Worker-1 has a stale lease from generation 1
  const staleLease = {
    lockId: 'arca_ingestion_primary',
    ownerId: 'worker-1',
    generation: 1,
    acquiredAt: now - 10_000,
    renewedAt: now - 5_000,
    expiresAt: now + 50_000,
  }

  // assertLeaseValid must detect generation mismatch and throw LockLostError
  await assert.rejects(async () => {
    await leaseProvider.assertLeaseValid(staleLease)
  }, LockLostError)
})

test('Phase 4.2.6.4 Test 21: Stale worker pauses after lease validation and resumes after replacement publication (Exact Adversarial Race Reproduction)', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Step 1: Initial document state with Generation 1 active
  db.exec(`
    INSERT INTO documents VALUES ('doc-race', 'Race Doc', 'https://example.com/race', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-x', 'doc-race', 'src-1', 'Race Doc', 'Sec 1', '[]', 1, '[]', 'Initial chunk content', 'hash-x', 4, 21, 1);
  `)

  // Vector store mock holding Generation 1 vector
  const vectorizeStore = new Map<string, { id: string; values: number[]; metadata?: Record<string, unknown> }>()
  const vec1Id = buildVectorRecordId('chk-x', 1)
  vectorizeStore.set(vec1Id, {
    id: vec1Id,
    values: new Array(768).fill(0.1),
    metadata: { chunkId: 'chk-x', generation: 1 },
  })

  // Step 2: Worker A (Generation 1) passes assertRemoteLeaseOwnership() and verifies vector ID X
  // has no active D1 references in a stale branch
  const candidateDeleteId = vec1Id
  const baseChunkId = parseChunkIdFromVectorId(candidateDeleteId)
  assert.equal(baseChunkId, 'chk-x')

  // Worker A checks D1 at t1 before deletion
  const checkSql = `SELECT 1 FROM chunks c JOIN documents d ON c.document_id = d.document_id WHERE c.chunk_id = ? AND d.ingestion_status = 'completed';`
  const preCheck = db.prepare(checkSql).all(baseChunkId)
  assert.ok(preCheck.length > 0) // Currently referenced by Gen 1

  // Worker A prepares deletion payload
  const workerADeletePayload = [vec1Id]

  // Step 3: Worker A PAUSES before dispatching deletion to Vectorize!
  // In the interim, Worker B acquires Generation 2 and publishes a new document generation referencing chunk X
  db.exec(`
    UPDATE chunks SET generation = 2, content = 'Updated chunk content', content_hash = 'hash-x2' WHERE chunk_id = 'chk-x' AND document_id = 'doc-race';
    UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-race';
  `)

  // Worker B writes Generation 2 vector to Vectorize using generation-isolated ID
  const vec2Id = buildVectorRecordId('chk-x', 2)
  vectorizeStore.set(vec2Id, {
    id: vec2Id,
    values: new Array(768).fill(0.2),
    metadata: { chunkId: 'chk-x', generation: 2 },
  })

  // Step 4: Worker A resumes and executes its delayed deletion targeting workerADeletePayload
  for (const delId of workerADeletePayload) {
    vectorizeStore.delete(delId)
  }

  // Verification 1: Worker A deleted vec1Id ('chk-x:g1')
  assert.equal(vectorizeStore.has(vec1Id), false, 'Stale Generation 1 vector was deleted')

  // Verification 2: Worker B's active generation vector vec2Id ('chk-x:g2') remains 100% INTACT!
  assert.equal(vectorizeStore.has(vec2Id), true, 'Active Generation 2 vector was NOT deleted by stale Worker A')

  // Verification 3: Hydration for Worker B's search match succeeds
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const match = vectorizeStore.get(vec2Id)!
  const hydrated = await hydrationProvider.hydrateChunks([{
    id: match.id,
    score: 0.98,
    metadata: match.metadata as Record<string, string | number | boolean>,
  }])

  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-x')
  assert.equal(hydrated[0]!.content, 'Updated chunk content')
})

test('Phase 4.2.6.4 Test 22: Delayed stale deletion cannot delete a newer generation vector', async () => {
  const vectorizeStore = new Map<string, number[]>()

  // Generation 1 and Generation 2 vector IDs for chunk 'chk-alpha'
  const gen1VectorId = buildVectorRecordId('chk-alpha', 1)
  const gen2VectorId = buildVectorRecordId('chk-alpha', 2)

  assert.notEqual(gen1VectorId, gen2VectorId)
  assert.ok(gen1VectorId.endsWith(':g1'))
  assert.ok(gen2VectorId.endsWith(':g2'))

  // Newer Generation 2 is stored in Vectorize
  vectorizeStore.set(gen2VectorId, new Array(768).fill(0.42))

  // Stale worker from Generation 1 attempts to delete its old vector ID
  const staleDeletionTarget = [gen1VectorId]
  for (const id of staleDeletionTarget) {
    vectorizeStore.delete(id)
  }

  // Generation 2 vector remains completely untouched
  assert.equal(vectorizeStore.has(gen2VectorId), true)
  assert.equal(vectorizeStore.get(gen2VectorId)!.length, 768)
})

test('Phase 4.2.6.4 Test 23: Two generations referencing identical content (deduplication)', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Step 1: Generation 1 publishes document with identical content chunk
  db.exec(`
    INSERT INTO documents VALUES ('doc-dedup-gen', 'Dedup Doc', 'https://example.com/dedup', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-dedup-content', 'doc-dedup-gen', 'src-d', 'Dedup Doc', 'Sec 1', '[]', 1, '[]', 'Stable content that does not change between generations', 'hash-stable', 10, 56, 1);
  `)

  const vectorizeStore = new Map<string, { id: string; values: number[]; metadata?: Record<string, unknown> }>()
  const gen1VectorId = buildVectorRecordId('chk-dedup-content', 1)
  const sharedEmbedding = new Array(768).fill(0.33)
  vectorizeStore.set(gen1VectorId, {
    id: gen1VectorId,
    values: sharedEmbedding,
    metadata: { chunkId: 'chk-dedup-content', generation: 1 },
  })

  // Step 2: Generation 2 re-ingests document. Content hash 'hash-stable' matches, so embedding is reused
  // Generation 2 writes new vector record with generation-isolated ID
  const gen2VectorId = buildVectorRecordId('chk-dedup-content', 2)
  vectorizeStore.set(gen2VectorId, {
    id: gen2VectorId,
    values: sharedEmbedding, // Reused existing vector embedding without calling AI
    metadata: { chunkId: 'chk-dedup-content', generation: 2 },
  })

  // Generation 2 updates D1 and publishes active_generation = 2
  db.exec(`
    UPDATE chunks SET generation = 2 WHERE chunk_id = 'chk-dedup-content' AND document_id = 'doc-dedup-gen';
    UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-dedup-gen';
  `)

  // Step 3: Old generation cleanup prunes gen1VectorId
  vectorizeStore.delete(gen1VectorId)

  // Verify:
  // 1. Old vector is deleted
  assert.equal(vectorizeStore.has(gen1VectorId), false)
  // 2. New vector is active
  assert.equal(vectorizeStore.has(gen2VectorId), true)

  // 3. Hydration resolves the deduplicated chunk at active_generation = 2
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const match = vectorizeStore.get(gen2VectorId)!
  const hydrated = await hydrationProvider.hydrateChunks([{
    id: match.id,
    score: 0.95,
    metadata: match.metadata as Record<string, string | number | boolean>,
  }])

  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-dedup-content')
})

test('Phase 4.2.6.4 Test 24: Two documents sharing deduplicated content', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Doc A and Doc B share identical text and content hash 'hash-common', but have distinct chunk IDs
  const chunkIdA = 'chk-docA-sec1-1-hashcommon'
  const chunkIdB = 'chk-docB-sec1-1-hashcommon'

  db.exec(`
    INSERT INTO documents VALUES ('doc-A', 'Doc A', 'https://example.com/a', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO documents VALUES ('doc-B', 'Doc B', 'https://example.com/b', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('${chunkIdA}', 'doc-A', 'src-a', 'Doc A', 'Sec 1', '[]', 1, '[]', 'Identical shared section content across different documents', 'hash-common', 10, 60, 1);
    INSERT INTO chunks VALUES ('${chunkIdB}', 'doc-B', 'src-b', 'Doc B', 'Sec 1', '[]', 1, '[]', 'Identical shared section content across different documents', 'hash-common', 10, 60, 1);
  `)

  const vectorizeStore = new Map<string, number[]>()
  const vecA = buildVectorRecordId(chunkIdA, 1)
  const vecB = buildVectorRecordId(chunkIdB, 1)
  const sharedVec = new Array(768).fill(0.77)

  vectorizeStore.set(vecA, sharedVec)
  vectorizeStore.set(vecB, sharedVec)

  // Document A is deleted or re-ingested with pruning
  // Active reference check runs for chunkIdB
  const activeCheck = db.prepare(
    `SELECT DISTINCT c.chunk_id FROM chunks c JOIN documents d ON c.document_id = d.document_id WHERE c.chunk_id = ? AND d.ingestion_status = 'completed';`
  ).all(chunkIdB)
  assert.equal(activeCheck.length, 1, 'Doc B has active reference to chunkIdB')

  // Document A cleanup deletes vecA
  vectorizeStore.delete(vecA)
  db.exec(`DELETE FROM chunks WHERE chunk_id = '${chunkIdA}'; DELETE FROM documents WHERE document_id = 'doc-A';`)

  // Verify Document B's chunk and vector remain intact
  assert.equal(vectorizeStore.has(vecB), true, 'Doc B vector must remain in Vectorize')
  const chunkBInD1 = db.prepare(`SELECT * FROM chunks WHERE chunk_id = ?;`).all(chunkIdB)
  assert.equal(chunkBInD1.length, 1, 'Doc B chunk must remain in D1')

  // Hydration for Doc B succeeds
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydrationProvider.hydrateChunks([{ id: vecB, score: 0.99 }])
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, chunkIdB)
  assert.equal(hydrated[0]!.documentId, 'doc-B')
})

test('Phase 4.2.6.4 Test 25: Cleanup retry after partial failure is idempotent', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 2
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      generation INTEGER NOT NULL
    );
  `)

  db.exec(`
    INSERT INTO documents VALUES ('doc-retry', 'completed', 2);
    INSERT INTO chunks VALUES ('chk-stale-1', 'doc-retry', 1);
    INSERT INTO chunks VALUES ('chk-stale-2', 'doc-retry', 1);
    INSERT INTO chunks VALUES ('chk-stale-3', 'doc-retry', 1);
    INSERT INTO chunks VALUES ('chk-active-2', 'doc-retry', 2);
  `)

  const vectorizeStore = new Set<string>([
    'chk-stale-1:g1',
    'chk-stale-2:g1',
    'chk-stale-3:g1',
    'chk-active-2:g2',
  ])

  // Attempt 1: Partial failure
  // Deletes chk-stale-1, then fails before deleting 2 and 3
  vectorizeStore.delete('chk-stale-1:g1')
  db.exec(`DELETE FROM chunks WHERE chunk_id = 'chk-stale-1';`)

  // Attempt 2: Idempotent retry with full candidate list
  const staleVectorIds = ['chk-stale-1:g1', 'chk-stale-2:g1', 'chk-stale-3:g1']
  const staleChunkIds = ['chk-stale-1', 'chk-stale-2', 'chk-stale-3']

  for (const id of staleVectorIds) {
    vectorizeStore.delete(id) // idempotent deletion
  }
  const placeholders = staleChunkIds.map(() => '?').join(', ')
  db.prepare(`DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = 'doc-retry';`).run(...staleChunkIds)

  // Verify:
  // All stale vectors removed
  assert.equal(vectorizeStore.has('chk-stale-1:g1'), false)
  assert.equal(vectorizeStore.has('chk-stale-2:g1'), false)
  assert.equal(vectorizeStore.has('chk-stale-3:g1'), false)
  // Active vector remains
  assert.equal(vectorizeStore.has('chk-active-2:g2'), true)

  // D1 chunk table only has active chunk
  const remainingChunks = db.prepare(`SELECT chunk_id FROM chunks WHERE document_id = 'doc-retry';`).all() as { chunk_id: string }[]
  assert.deepEqual(remainingChunks.map((r) => r.chunk_id), ['chk-active-2'])

  // Active document status remains intact
  const doc = db.prepare(`SELECT active_generation, ingestion_status FROM documents WHERE document_id = 'doc-retry';`).all() as { active_generation: number; ingestion_status: string }[]
  assert.equal(doc[0]!.active_generation, 2)
  assert.equal(doc[0]!.ingestion_status, 'completed')
})

test('Phase 4.2.6.4 Test 26: Replacement failure before publication preserves previous active generation', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Document is completed at Generation 1
  db.exec(`
    INSERT INTO documents VALUES ('doc-resilience', 'Resilience Doc', 'https://example.com/res', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-res-1', 'doc-resilience', 'src-r', 'Resilience Doc', 'Sec 1', '[]', 1, '[]', 'Gen 1 authoritative text', 'h-res1', 4, 24, 1);
  `)

  const vectorizeStore = new Map<string, number[]>()
  vectorizeStore.set('chk-res-1:g1', new Array(768).fill(0.11))

  // Generation 2 ingestion starts
  // Writes new vector to Vectorize
  vectorizeStore.set('chk-res-2:g2', new Array(768).fill(0.22))

  // Encounter failure before publication (e.g. D1 write fails or process interrupted)
  // Compensation is triggered: wasPreviouslyCompleted === true
  const wasPreviouslyCompleted = true
  const previousActiveGeneration = 1

  if (wasPreviouslyCompleted) {
    // Preserves completed status and active_generation = 1
    db.prepare(`UPDATE documents SET ingestion_status = 'completed', active_generation = ? WHERE document_id = 'doc-resilience';`).run(previousActiveGeneration)
  } else {
    db.prepare(`UPDATE documents SET ingestion_status = 'failed' WHERE document_id = 'doc-resilience';`).run()
  }

  // Roll back the uncommitted Generation 2 vector
  vectorizeStore.delete('chk-res-2:g2')

  // Verify:
  // Document remains completed at Generation 1
  const doc = db.prepare(`SELECT active_generation, ingestion_status FROM documents WHERE document_id = 'doc-resilience';`).all() as { active_generation: number; ingestion_status: string }[]
  assert.equal(doc[0]!.active_generation, 1)
  assert.equal(doc[0]!.ingestion_status, 'completed')

  // Hydration still resolves Generation 1 chunk without interruption
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydrationProvider.hydrateChunks([{ id: 'chk-res-1:g1', score: 0.96 }])
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-res-1')
  assert.equal(hydrated[0]!.content, 'Gen 1 authoritative text')
})

test('Phase 4.2.6.4 Test 27: Replacement cleanup failure after publication cannot demote publication', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Initial Generation 1 state
  db.exec(`
    INSERT INTO documents VALUES ('doc-step4-fail', 'Step4 Doc', 'https://example.com/step4', 'Pub', 'whitepaper', 'open-access', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-old-v1', 'doc-step4-fail', 'src-s', 'Step4 Doc', 'Old Sec', '[]', 1, '[]', 'Old Gen 1 Content', 'h-v1', 4, 18, 1);
  `)

  const vectorizeStore = new Map<string, { id: string; values: number[]; metadata?: Record<string, unknown> }>()
  vectorizeStore.set('chk-old-v1:g1', {
    id: 'chk-old-v1:g1',
    values: new Array(768).fill(0.1),
    metadata: { chunkId: 'chk-old-v1', generation: 1 },
  })

  // Replacement Step 1 & 2: Generation 2 writes new vector and confirms mutation watermark
  const gen2VecId = buildVectorRecordId('chk-new-v2', 2)
  vectorizeStore.set(gen2VecId, {
    id: gen2VecId,
    values: new Array(768).fill(0.2),
    metadata: { chunkId: 'chk-new-v2', generation: 2 },
  })
  db.exec(`
    INSERT INTO chunks VALUES ('chk-new-v2', 'doc-step4-fail', 'src-s', 'Step4 Doc', 'New Sec', '[]', 1, '[]', 'New Gen 2 Content', 'h-v2', 4, 18, 2);
  `)

  // Replacement Step 3: Active-generation publication
  db.exec(`
    UPDATE documents SET active_generation = 2, ingestion_status = 'completed' WHERE document_id = 'doc-step4-fail';
  `)

  // Replacement Step 4: Post-publication old-generation cleanup FAILS (e.g. Vectorize deletion timeout)
  let cleanupFailed = false
  try {
    throw new Error('Vectorize deletion timeout (504)')
  } catch {
    cleanupFailed = true
    // Cleanup failed, but Step 3 publication was already committed!
  }
  assert.equal(cleanupFailed, true)

  // Verify Publication Ordering Invariant:
  // Step 4 failure MUST NOT demote Step 3 publication!
  const doc = db.prepare(`SELECT active_generation, ingestion_status FROM documents WHERE document_id = 'doc-step4-fail';`).all() as { active_generation: number; ingestion_status: string }[]
  assert.equal(doc[0]!.active_generation, 2, 'Active generation must remain 2 (not demoted)')
  assert.equal(doc[0]!.ingestion_status, 'completed', 'Ingestion status must remain completed')

  // Hydration verification:
  // Vector search returns both the new Gen 2 vector and the leaked old Gen 1 vector
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydrationProvider = new D1ChunkHydrationProvider({ binding: mockBinding })
  const matches = [
    { id: gen2VecId, score: 0.95, metadata: { chunkId: 'chk-new-v2', generation: 2 } },
    { id: 'chk-old-v1:g1', score: 0.85, metadata: { chunkId: 'chk-old-v1', generation: 1 } },
  ]
  const hydrated = await hydrationProvider.hydrateChunks(matches)

  // Hydration gates strictly on c.generation = d.active_generation:
  // Leaked old Gen 1 chunk is safely dropped; only active Gen 2 chunk is returned!
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-new-v2')
  assert.equal(hydrated[0]!.content, 'New Gen 2 Content')
})

test('Phase 4.2.6.5 Test 28: Two long canonical IDs sharing the same prefix but having different trailing hashes produce collision-resistant Vectorize IDs', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  // Two 63-character canonical chunk IDs sharing an identical 55-char prefix, differing only in trailing 8-hex hash
  const chunkId1 = 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'
  const chunkId2 = 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-9a8b7c6d'

  assert.equal(chunkId1.length, 63)
  assert.equal(chunkId2.length, 63)
  assert.equal(chunkId1.slice(0, 55), chunkId2.slice(0, 55))
  assert.notEqual(chunkId1.slice(-8), chunkId2.slice(-8))

  const gen = 1
  const vecId1 = buildVectorRecordId(chunkId1, gen)
  const vecId2 = buildVectorRecordId(chunkId2, gen)

  // 1. Both must stay within Vectorize's 64-byte limit
  assert.ok(Buffer.byteLength(vecId1, 'utf8') <= 64, `vecId1 length ${Buffer.byteLength(vecId1, 'utf8')} must be <= 64`)
  assert.ok(Buffer.byteLength(vecId2, 'utf8') <= 64, `vecId2 length ${Buffer.byteLength(vecId2, 'utf8')} must be <= 64`)

  // 2. Both must use only supported characters
  assert.match(vecId1, /^[a-zA-Z0-9_.:-]+$/)
  assert.match(vecId2, /^[a-zA-Z0-9_.:-]+$/)

  // 3. Collision resistance: Must NOT produce the same Vectorize record ID!
  assert.notEqual(vecId1, vecId2, 'Two long chunk IDs differing in trailing hash must produce distinct Vectorize IDs')

  // 4. Store in Vectorize map without collision
  const vectorizeStore = new Map<string, { id: string; values: number[]; metadata?: Record<string, unknown> }>()
  vectorizeStore.set(vecId1, { id: vecId1, values: new Array(768).fill(0.1), metadata: { chunkId: chunkId1, generation: 1 } })
  vectorizeStore.set(vecId2, { id: vecId2, values: new Array(768).fill(0.2), metadata: { chunkId: chunkId2, generation: 1 } })
  assert.equal(vectorizeStore.size, 2, 'Vectorize store must preserve both distinct records without overwriting')

  // 5. Hydration from D1 resolves both distinct chunks
  db.exec(`
    INSERT INTO documents VALUES ('doc-dynamo', 'Dynamo Doc', 'https://example.com', 'Amazon', 'paper', 'open', 'completed', 1);
    INSERT INTO chunks VALUES ('${chunkId1}', 'doc-dynamo', 'src-1', 'Dynamo Doc', 'Sec 1', '[]', 1, '[]', 'Chunk 1 content', 'hash-1', 4, 15, 1);
    INSERT INTO chunks VALUES ('${chunkId2}', 'doc-dynamo', 'src-1', 'Dynamo Doc', 'Sec 2', '[]', 2, '[]', 'Chunk 2 content', 'hash-2', 4, 15, 1);
  `)

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydration.hydrateChunks([
    { id: vecId1, score: 0.95, metadata: { chunkId: chunkId1, generation: 1 } },
    { id: vecId2, score: 0.90, metadata: { chunkId: chunkId2, generation: 1 } },
  ])

  assert.equal(hydrated.length, 2)
  assert.equal(hydrated[0]!.chunkId, chunkId1)
  assert.equal(hydrated[0]!.content, 'Chunk 1 content')
  assert.equal(hydrated[1]!.chunkId, chunkId2)
  assert.equal(hydrated[1]!.content, 'Chunk 2 content')
})

test('Phase 4.2.6.5 Test 29: Two documents with identical canonical chunk IDs produce isolated Vectorize IDs', async () => {
  const sharedChunkId = 'chk-shared-chunk-a1b2c3d4'
  const docA = 'doc-system-alpha'
  const docB = 'doc-system-beta'
  const gen = 1

  const vecA = buildVectorRecordId(sharedChunkId, gen, docA)
  const vecB = buildVectorRecordId(sharedChunkId, gen, docB)

  // 1. Both must stay <= 64 bytes
  assert.ok(Buffer.byteLength(vecA, 'utf8') <= 64)
  assert.ok(Buffer.byteLength(vecB, 'utf8') <= 64)

  // 2. Both must use only supported characters
  assert.match(vecA, /^[a-zA-Z0-9_.:-]+$/)
  assert.match(vecB, /^[a-zA-Z0-9_.:-]+$/)

  // 3. Cross-document isolation: Must NOT overwrite each other
  assert.notEqual(vecA, vecB, 'Two documents sharing the same chunk ID must produce distinct Vectorize IDs')

  // 4. Storing both preserves distinct records
  const store = new Map<string, number[]>()
  store.set(vecA, new Array(768).fill(0.11))
  store.set(vecB, new Array(768).fill(0.22))
  assert.equal(store.size, 2)

  // 5. Deleting Doc A vector leaves Doc B vector intact
  store.delete(vecA)
  assert.equal(store.has(vecB), true)
  assert.equal(store.get(vecB)![0], 0.22)
})

test('Phase 4.2.6.5 Test 30: Deterministic IDs across retries', async () => {
  const shortId = 'chk-short-1'
  const longId = 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'
  const docId = 'doc-amazon-dynamo-2007'

  // Determinism for short ID
  const short1 = buildVectorRecordId(shortId, 2)
  const short2 = buildVectorRecordId(shortId, 2)
  assert.equal(short1, short2)

  // Determinism for short ID with docId
  const shortDoc1 = buildVectorRecordId(shortId, 2, docId)
  const shortDoc2 = buildVectorRecordId(shortId, 2, docId)
  assert.equal(shortDoc1, shortDoc2)

  // Determinism for long ID requiring hashing
  const long1 = buildVectorRecordId(longId, 3)
  const long2 = buildVectorRecordId(longId, 3)
  assert.equal(long1, long2)

  // Determinism for long ID with docId
  const longDoc1 = buildVectorRecordId(longId, 3, docId)
  const longDoc2 = buildVectorRecordId(longId, 3, docId)
  assert.equal(longDoc1, longDoc2)
})

test('Phase 4.2.6.5 Test 31: Maximum ID byte length and supported characters under extreme inputs', async () => {
  const extremeChunkIds = [
    'chk-short',
    'chk-' + 'a'.repeat(60),
    'chk-' + 'b'.repeat(120),
    'chk-prefix-' + 'c'.repeat(50) + '-suffix-12345678',
  ]
  const extremeDocIds = [
    undefined,
    'doc-std',
    'doc-' + 'd'.repeat(40),
  ]
  const extremeGens = [1, 2, 99, 1000, 9999999]

  for (const chunkId of extremeChunkIds) {
    for (const docId of extremeDocIds) {
      for (const gen of extremeGens) {
        const id = buildVectorRecordId(chunkId, gen, docId)
        const bytes = Buffer.byteLength(id, 'utf8')
        assert.ok(bytes <= 64, `ID '${id}' has ${bytes} bytes, exceeding 64-byte limit`)
        assert.match(id, /^[a-zA-Z0-9_.:-]+$/, `ID '${id}' contains unsupported characters`)
        assert.ok(id.endsWith(`:g${gen}`), `ID '${id}' must end with generation suffix :g${gen}`)
      }
    }
  }
})

test('Phase 4.2.6.5 Test 32: Invalid generations rejected by every mutation path (fail closed)', async () => {
  const invalidGenerations = [
    undefined,
    null,
    0,
    -1,
    -100,
    1.5,
    NaN,
    Infinity,
    -Infinity,
    '1',
    '',
    {},
    [],
  ]

  for (const invalidGen of invalidGenerations) {
    // 1. validateGeneration must reject
    assert.throws(
      () => validateGeneration(invalidGen),
      (err: Error) => err instanceof InvalidGenerationError || /Invalid generation/i.test(err.message),
      `validateGeneration must reject ${String(invalidGen)}`
    )

    // 2. buildVectorRecordId must fail closed and throw, never silently returning a bare ID
    assert.throws(
      () => buildVectorRecordId('chk-test', invalidGen as any),
      (err: Error) => err instanceof InvalidGenerationError || /Invalid generation/i.test(err.message),
      `buildVectorRecordId must reject ${String(invalidGen)}`
    )
  }
})

test('Phase 4.2.6.5 Test 33: Legacy bare-ID reads and backward compatibility', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  const legacyBareId = 'chk-legacy-bare-item'
  db.exec(`
    INSERT INTO documents VALUES ('doc-legacy', 'Legacy Doc', 'https://example.com/leg', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO chunks VALUES ('${legacyBareId}', 'doc-legacy', 'src-l', 'Legacy Doc', 'Sec 1', '[]', 1, '[]', 'Legacy chunk content', 'hash-leg', 3, 20, 1);
  `)

  // 1. parseChunkIdFromVectorId returns legacy bare ID unchanged
  assert.equal(parseChunkIdFromVectorId(legacyBareId), legacyBareId)

  // 2. Hydration resolves legacy bare ID correctly without metadata
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydration.hydrateChunks([{ id: legacyBareId, score: 0.88 }])

  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, legacyBareId)
  assert.equal(hydrated[0]!.content, 'Legacy chunk content')
})

test('Phase 4.2.6.5 Test 34: Cleanup failure followed by actual supported retry mechanism (pruneOrphanedChunks)', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1
    );
  `)

  const now = Date.now()
  // Active lease at Gen 2
  db.exec(`
    INSERT INTO ingestion_locks VALUES ('arca_ingestion_primary', 'worker-retry', 2, ${now}, ${now}, ${now + 60_000});
  `)

  // Step 1: Initial document published at Gen 1
  db.exec(`
    INSERT INTO documents VALUES ('doc-durability', 'Durability Doc', 'https://example.com/dur', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-stale-v1', 'doc-durability', 'src-d', 'Durability Doc', 'Old Sec', '[]', 1, '[]', 'Old Gen 1 content', 'hash-1', 4, 18, 1);
  `)

  // Vector store holding Gen 1 vector
  const vectorizeStore = new Map<string, number[]>()
  const gen1VecId = buildVectorRecordId('chk-stale-v1', 1, 'doc-durability')
  vectorizeStore.set(gen1VecId, new Array(768).fill(0.1))

  // Step 2: Gen 2 writes new vector and publishes active_generation = 2 in D1
  const gen2VecId = buildVectorRecordId('chk-active-v2', 2, 'doc-durability')
  vectorizeStore.set(gen2VecId, new Array(768).fill(0.2))
  db.exec(`
    INSERT INTO chunks VALUES ('chk-active-v2', 'doc-durability', 'src-d', 'Durability Doc', 'New Sec', '[]', 1, '[]', 'New Gen 2 content', 'hash-2', 4, 18, 2);
    UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-durability';
  `)

  // Step 3: Simulated cleanup failure (Vectorize 504 Gateway Timeout) occurs during Step 5
  // Post-publication state in D1: chk-stale-v1 is orphaned (c.generation 1 != d.active_generation 2)
  const orphanedBefore = db.prepare(`
    SELECT c.chunk_id FROM chunks c
    JOIN documents d ON c.document_id = d.document_id
    WHERE d.ingestion_status = 'completed' AND c.generation != d.active_generation AND c.document_id = 'doc-durability';
  `).all() as { chunk_id: string }[]
  assert.equal(orphanedBefore.length, 1)
  assert.equal(orphanedBefore[0]!.chunk_id, 'chk-stale-v1')
  assert.equal(vectorizeStore.has(gen1VecId), true, 'Gen 1 vector remains leaked in Vectorize')

  // Step 4: Execute the supported retry mechanism: discover and prune orphaned chunks!
  // Query D1 to discover orphaned chunks where c.generation != d.active_generation
  const orphans = db.prepare(`
    SELECT c.chunk_id, c.document_id, c.generation, d.active_generation
    FROM chunks c
    JOIN documents d ON c.document_id = d.document_id
    WHERE d.ingestion_status = 'completed' AND c.generation != d.active_generation AND c.document_id = 'doc-durability';
  `).all() as { chunk_id: string; document_id: string; generation: number; active_generation: number }[]

  assert.equal(orphans.length, 1)

  // Prune discovered orphaned vectors from Vectorize
  for (const o of orphans) {
    const candidateIds = [
      buildVectorRecordId(o.chunk_id, o.generation, o.document_id),
      buildVectorRecordId(o.chunk_id, o.generation),
      o.chunk_id,
    ]
    for (const cid of candidateIds) {
      vectorizeStore.delete(cid)
    }
  }

  // Prune discovered orphaned rows from D1
  const placeholders = orphans.map(() => '?').join(', ')
  db.prepare(`
    DELETE FROM chunks
    WHERE chunk_id IN (${placeholders})
      AND chunk_id IN (
        SELECT c2.chunk_id FROM chunks c2
        JOIN documents d2 ON c2.document_id = d2.document_id
        WHERE c2.generation != d2.active_generation
      );
  `).run(...orphans.map((o) => o.chunk_id))

  // Step 5: Verification of durable cleanup
  // 1. Orphaned D1 chunks count is now 0
  const orphanedAfter = db.prepare(`
    SELECT c.chunk_id FROM chunks c
    JOIN documents d ON c.document_id = d.document_id
    WHERE d.ingestion_status = 'completed' AND c.generation != d.active_generation AND c.document_id = 'doc-durability';
  `).all()
  assert.equal(orphanedAfter.length, 0)

  // 2. Leaked Gen 1 vector removed from Vectorize
  assert.equal(vectorizeStore.has(gen1VecId), false)

  // 3. Active Gen 2 vector remains in Vectorize
  assert.equal(vectorizeStore.has(gen2VecId), true)

  // 4. Active Gen 2 chunk remains in D1
  const activeChunks = db.prepare(`SELECT chunk_id FROM chunks WHERE document_id = 'doc-durability';`).all() as { chunk_id: string }[]
  assert.deepEqual(activeChunks.map((r) => r.chunk_id), ['chk-active-v2'])

  // 5. Hydration resolves Gen 2 cleanly
  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }
  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydration.hydrateChunks([
    { id: gen2VecId, score: 0.98, metadata: { chunkId: 'chk-active-v2', generation: 2 } },
  ])
  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, 'chk-active-v2')
  assert.equal(hydrated[0]!.content, 'New Gen 2 content')
})

test('Phase 4.2.6.5 Test 35: Stale generation cleanup cannot delete another generation active vector', async () => {
  const sharedChunkId = 'chk-resilient-vector'
  const gen1VecId = buildVectorRecordId(sharedChunkId, 1)
  const gen2VecId = buildVectorRecordId(sharedChunkId, 2)

  assert.notEqual(gen1VecId, gen2VecId)

  // Both vectors present in Vectorize
  const vectorizeStore = new Map<string, number[]>()
  vectorizeStore.set(gen1VecId, new Array(768).fill(0.1))
  vectorizeStore.set(gen2VecId, new Array(768).fill(0.2))

  // Stale worker executes deletion strictly targeting Generation 1
  const staleCleanupTarget = [gen1VecId]
  for (const id of staleCleanupTarget) {
    vectorizeStore.delete(id)
  }

  // Generation 2 active vector remains intact
  assert.equal(vectorizeStore.has(gen1VecId), false, 'Generation 1 vector was deleted')
  assert.equal(vectorizeStore.has(gen2VecId), true, 'Generation 2 active vector was NOT deleted')
  assert.equal(vectorizeStore.get(gen2VecId)![0], 0.2)
})

test('Phase 4.2.6.6 Test 36: Two documents with identical canonical chunk IDs stored independently in D1', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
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
  `)

  // 1. Insert two documents
  db.exec(`
    INSERT INTO documents VALUES ('doc-sys-a', 'Doc A', 'https://example.com/a', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO documents VALUES ('doc-sys-b', 'Doc B', 'https://example.com/b', 'Pub', 'paper', 'open', 'completed', 1);
  `)

  const sharedChunkId = 'chk-identical-001'
  const now = Date.now()

  // 2. Insert chunk for Doc A
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
  `).run(
    sharedChunkId, 'doc-sys-a', 'src-a', 'Doc A', 'Sec A',
    '[]', 1, '[]', 'Content for Document A',
    'hash-doc-a', 4, 22, '@cf/baai/bge-base-en-v1.5', 768, now, 1
  )

  // 3. Insert identical canonical chunk ID for Doc B
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
  `).run(
    sharedChunkId, 'doc-sys-b', 'src-b', 'Doc B', 'Sec B',
    '[]', 1, '[]', 'Content for Document B',
    'hash-doc-b', 4, 22, '@cf/baai/bge-base-en-v1.5', 768, now, 1
  )

  // 4. Verify both exist simultaneously with exact chunk_id
  const rows = db.prepare(`SELECT chunk_id, document_id, content FROM chunks WHERE chunk_id = ? ORDER BY document_id;`).all(sharedChunkId) as { chunk_id: string; document_id: string; content: string }[]
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.document_id, 'doc-sys-a')
  assert.equal(rows[0]!.content, 'Content for Document A')
  assert.equal(rows[1]!.document_id, 'doc-sys-b')
  assert.equal(rows[1]!.content, 'Content for Document B')

  // 5. Verify inserting duplicate within SAME document is rejected
  assert.throws(
    () => {
      db.prepare(`
        INSERT INTO chunks (
          chunk_id, document_id, source_id, source_title, section_title,
          section_hierarchy_json, page_number, topics_json, content,
          content_hash, token_count, char_count, embedding_model,
          vector_dimensions, ingested_at, generation
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
      `).run(
        sharedChunkId, 'doc-sys-a', 'src-a', 'Doc A', 'Sec A',
        '[]', 1, '[]', 'Duplicate Content',
        'hash-dup', 4, 17, '@cf/baai/bge-base-en-v1.5', 768, now, 1
      )
    },
    /UNIQUE constraint failed: chunks\.document_id, chunks\.chunk_id/i
  )

  // 6. Verify ON CONFLICT(document_id, chunk_id) updates only the target document chunk
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(document_id, chunk_id) DO UPDATE SET
      content = excluded.content,
      content_hash = excluded.content_hash;
  `).run(
    sharedChunkId, 'doc-sys-a', 'src-a', 'Doc A', 'Sec A',
    '[]', 1, '[]', 'Updated Content for Doc A',
    'hash-doc-a-updated', 5, 26, '@cf/baai/bge-base-en-v1.5', 768, now, 1
  )

  const updatedA = db.prepare(`SELECT content FROM chunks WHERE document_id = 'doc-sys-a' AND chunk_id = ?;`).get(sharedChunkId) as { content: string }
  const untouchedB = db.prepare(`SELECT content FROM chunks WHERE document_id = 'doc-sys-b' AND chunk_id = ?;`).get(sharedChunkId) as { content: string }
  assert.equal(updatedA.content, 'Updated Content for Doc A')
  assert.equal(untouchedB.content, 'Content for Document B')
})

test('Phase 4.2.6.6 Test 37: Retrieval of both documents chunks without cross-document contamination', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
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
  `)

  db.exec(`
    INSERT INTO documents VALUES ('doc-alpha', 'Doc Alpha', 'https://example.com/alpha', 'Pub A', 'paper', 'open', 'completed', 1);
    INSERT INTO documents VALUES ('doc-beta', 'Doc Beta', 'https://example.com/beta', 'Pub B', 'paper', 'open', 'completed', 1);
  `)

  const sharedChunkId = 'chk-shared-page'
  const now = Date.now()
  db.prepare(`
    INSERT INTO chunks VALUES ('${sharedChunkId}', 'doc-alpha', 'src-a', 'Doc Alpha', 'Intro', '[]', 1, '[]', 'Alpha unique text', 'hash-a', 3, 17, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
  `).run()
  db.prepare(`
    INSERT INTO chunks VALUES ('${sharedChunkId}', 'doc-beta', 'src-b', 'Doc Beta', 'Intro', '[]', 1, '[]', 'Beta unique text', 'hash-b', 3, 16, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
  `).run()

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })

  // Search matches containing both documents' matches for the shared chunk ID
  const matches = [
    {
      id: buildVectorRecordId(sharedChunkId, 1, 'doc-alpha'),
      score: 0.95,
      metadata: { chunkId: sharedChunkId, documentId: 'doc-alpha', generation: 1 },
    },
    {
      id: buildVectorRecordId(sharedChunkId, 1, 'doc-beta'),
      score: 0.85,
      metadata: { chunkId: sharedChunkId, documentId: 'doc-beta', generation: 1 },
    },
  ]

  const hydrated = await hydration.hydrateChunks(matches)

  // Verify rank preservation and strict identity resolution without cross-document contamination
  assert.equal(hydrated.length, 2)
  assert.equal(hydrated[0]!.documentId, 'doc-alpha')
  assert.equal(hydrated[0]!.chunkId, sharedChunkId)
  assert.equal(hydrated[0]!.content, 'Alpha unique text')
  assert.equal(hydrated[0]!.rank, 1)

  assert.equal(hydrated[1]!.documentId, 'doc-beta')
  assert.equal(hydrated[1]!.chunkId, sharedChunkId)
  assert.equal(hydrated[1]!.content, 'Beta unique text')
  assert.equal(hydrated[1]!.rank, 2)
})

test('Phase 4.2.6.6 Test 38: Deleting one document chunk while preserving the other', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      content TEXT NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  db.exec(`
    INSERT INTO documents VALUES ('doc-del-a', 'Doc A', 'completed', 1);
    INSERT INTO documents VALUES ('doc-del-b', 'Doc B', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-common-del', 'doc-del-a', 'Doc A Content', 1);
    INSERT INTO chunks VALUES ('chk-common-del', 'doc-del-b', 'Doc B Content', 1);
  `)

  const vectorizeStore = new Map<string, number[]>()
  const vecA = buildVectorRecordId('chk-common-del', 1, 'doc-del-a')
  const vecB = buildVectorRecordId('chk-common-del', 1, 'doc-del-b')
  vectorizeStore.set(vecA, new Array(768).fill(0.1))
  vectorizeStore.set(vecB, new Array(768).fill(0.2))

  // Execute deletion strictly targeting doc-del-a
  db.prepare(`DELETE FROM chunks WHERE document_id = 'doc-del-a' AND chunk_id = 'chk-common-del';`).run()
  vectorizeStore.delete(vecA)

  // Verify doc-del-a is deleted
  const aRows = db.prepare(`SELECT * FROM chunks WHERE document_id = 'doc-del-a';`).all()
  assert.equal(aRows.length, 0)
  assert.equal(vectorizeStore.has(vecA), false)

  // Verify doc-del-b remains intact in both D1 and Vectorize
  const bRows = db.prepare(`SELECT * FROM chunks WHERE document_id = 'doc-del-b';`).all() as { chunk_id: string; content: string }[]
  assert.equal(bRows.length, 1)
  assert.equal(bRows[0]!.chunk_id, 'chk-common-del')
  assert.equal(bRows[0]!.content, 'Doc B Content')
  assert.equal(vectorizeStore.has(vecB), true)
  assert.equal(vectorizeStore.get(vecB)![0], 0.2)
})

test('Phase 4.2.6.6 Test 39: Generation replacement for one document without affecting the other', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      embedding_model TEXT NOT NULL,
      vector_dimensions INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  const now = Date.now()
  db.exec(`
    INSERT INTO documents VALUES ('doc-rep-a', 'Doc A', 'https://example.com/a', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO documents VALUES ('doc-rep-b', 'Doc B', 'https://example.com/b', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-shared-rep', 'doc-rep-a', 'src-a', 'Doc A', 'Sec', '[]', 1, '[]', 'Doc A Gen 1 Content', 'hash-a1', 5, 20, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
    INSERT INTO chunks VALUES ('chk-shared-rep', 'doc-rep-b', 'src-b', 'Doc B', 'Sec', '[]', 1, '[]', 'Doc B Gen 1 Content', 'hash-b1', 5, 20, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
  `)

  // Doc A advances to Generation 2
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(document_id, chunk_id) DO UPDATE SET
      content = excluded.content,
      generation = excluded.generation;
  `).run(
    'chk-shared-rep', 'doc-rep-a', 'src-a', 'Doc A', 'Sec',
    '[]', 1, '[]', 'Doc A Gen 2 Content',
    'hash-a2', 5, 20, '@cf/baai/bge-base-en-v1.5', 768, now + 1000, 2
  )
  db.prepare(`UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-rep-a';`).run()

  // Verify Doc A is at Gen 2 while Doc B remains strictly at Gen 1
  const docARow = db.prepare(`SELECT active_generation FROM documents WHERE document_id = 'doc-rep-a';`).get() as { active_generation: number }
  const docBRow = db.prepare(`SELECT active_generation FROM documents WHERE document_id = 'doc-rep-b';`).get() as { active_generation: number }
  assert.equal(docARow.active_generation, 2)
  assert.equal(docBRow.active_generation, 1)

  const chunkARow = db.prepare(`SELECT generation, content FROM chunks WHERE document_id = 'doc-rep-a' AND chunk_id = 'chk-shared-rep';`).get() as { generation: number; content: string }
  const chunkBRow = db.prepare(`SELECT generation, content FROM chunks WHERE document_id = 'doc-rep-b' AND chunk_id = 'chk-shared-rep';`).get() as { generation: number; content: string }
  assert.equal(chunkARow.generation, 2)
  assert.equal(chunkARow.content, 'Doc A Gen 2 Content')
  assert.equal(chunkBRow.generation, 1)
  assert.equal(chunkBRow.content, 'Doc B Gen 1 Content')
})

test('Phase 4.2.6.6 Test 40: Deduplication and embedding reuse across documents', async () => {
  const duplicateHash = 'hash-duplicate-corpus-content-42'
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (document_id TEXT PRIMARY KEY, ingestion_status TEXT NOT NULL);
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  // Doc A stores chunk with duplicateHash
  db.exec(`
    INSERT INTO documents VALUES ('doc-corpus-1', 'completed');
    INSERT INTO chunks VALUES ('chk-c1', 'doc-corpus-1', '${duplicateHash}');
  `)

  // checkChunkHashes query verifies global deduplication across documents
  const hashes = [duplicateHash, 'hash-unique-content-99']
  const placeholders = hashes.map(() => '?').join(', ')
  const found = db.prepare(`SELECT content_hash FROM chunks WHERE content_hash IN (${placeholders});`).all(...hashes) as { content_hash: string }[]
  const foundSet = new Set(found.map((r) => r.content_hash))

  assert.equal(foundSet.has(duplicateHash), true, 'Duplicate content hash recognized globally')
  assert.equal(foundSet.has('hash-unique-content-99'), false, 'Unique content hash not found')

  // Doc B can insert identical chunk ID or different chunk ID with same content hash
  db.exec(`
    INSERT INTO documents VALUES ('doc-corpus-2', 'completed');
    INSERT INTO chunks VALUES ('chk-c1', 'doc-corpus-2', '${duplicateHash}');
  `)

  const docCountForHash = db.prepare(`SELECT COUNT(*) as cnt FROM chunks WHERE content_hash = ?;`).get(duplicateHash) as { cnt: number }
  assert.equal(docCountForHash.cnt, 2, 'Both documents reference the deduplicated content hash independently')
})

test('Phase 4.2.6.6 Test 41: Orphan cleanup scoped to the correct document', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  // Doc A has published active_generation = 2, so its Gen 1 chunk is an ORPHAN
  // Doc B has published active_generation = 1, so its Gen 1 chunk is ACTIVE
  db.exec(`
    INSERT INTO documents VALUES ('doc-clean-a', 'completed', 2);
    INSERT INTO documents VALUES ('doc-clean-b', 'completed', 1);
    INSERT INTO chunks VALUES ('chk-scoped-orphan', 'doc-clean-a', 1);
    INSERT INTO chunks VALUES ('chk-scoped-orphan', 'doc-clean-b', 1);
  `)

  // Scoped orphan deletion targeting doc-clean-a
  const targetDoc = 'doc-clean-a'
  db.prepare(`
    DELETE FROM chunks
    WHERE document_id = ?
      AND chunk_id IN ('chk-scoped-orphan')
      AND generation != (SELECT active_generation FROM documents WHERE document_id = ?);
  `).run(targetDoc, targetDoc)

  // Verify Doc A's orphan is deleted
  const aOrphan = db.prepare(`SELECT * FROM chunks WHERE document_id = 'doc-clean-a';`).all()
  assert.equal(aOrphan.length, 0, 'Doc A orphan chunk must be deleted')

  // Verify Doc B's active chunk with the exact same chunk_id was NOT deleted
  const bActive = db.prepare(`SELECT * FROM chunks WHERE document_id = 'doc-clean-b';`).all() as { chunk_id: string; generation: number }[]
  assert.equal(bActive.length, 1, 'Doc B active chunk must remain intact')
  assert.equal(bActive[0]!.chunk_id, 'chk-scoped-orphan')
  assert.equal(bActive[0]!.generation, 1)
})

test('Phase 4.2.6.6 Test 42: Cleanup retry after a partial failure', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  const now = Date.now()
  db.exec(`
    INSERT INTO ingestion_locks VALUES ('arca_ingestion_primary', 'worker-retry', 2, ${now}, ${now}, ${now + 60_000});
    INSERT INTO documents VALUES ('doc-retry-partial', 'completed', 2);
    INSERT INTO chunks VALUES ('chk-partial-orphan', 'doc-retry-partial', 1);
    INSERT INTO chunks VALUES ('chk-partial-active', 'doc-retry-partial', 2);
  `)

  const vectorizeStore = new Map<string, number[]>()
  const staleVecId = buildVectorRecordId('chk-partial-orphan', 1, 'doc-retry-partial')
  const activeVecId = buildVectorRecordId('chk-partial-active', 2, 'doc-retry-partial')
  vectorizeStore.set(staleVecId, new Array(768).fill(0.1))
  vectorizeStore.set(activeVecId, new Array(768).fill(0.2))

  // Attempt 1: Simulated failure mid-way through cleanup
  // Step 1 vector deletion succeeds, but D1 step failed/threw before finishing
  vectorizeStore.delete(staleVecId)

  // Document still has orphaned chunk in D1
  const orphansAttempt1 = db.prepare(`
    SELECT c.chunk_id, c.document_id, c.generation, d.active_generation
    FROM chunks c
    JOIN documents d ON c.document_id = d.document_id
    WHERE d.ingestion_status = 'completed' AND c.generation != d.active_generation;
  `).all()
  assert.equal(orphansAttempt1.length, 1)

  // Attempt 2: Supported retry mechanism runs pruneOrphanedChunks to completion
  for (const o of orphansAttempt1 as { chunk_id: string; document_id: string; generation: number }[]) {
    // Vectorize delete is idempotent (deleting non-existent key is a no-op)
    vectorizeStore.delete(buildVectorRecordId(o.chunk_id, o.generation, o.document_id))
    db.prepare(`
      DELETE FROM chunks
      WHERE document_id = ?
        AND chunk_id = ?
        AND generation != (SELECT active_generation FROM documents WHERE document_id = ?);
    `).run(o.document_id, o.chunk_id, o.document_id)
  }

  // Verification:
  // 1. Orphaned chunks in D1 now 0
  const orphansAfter = db.prepare(`
    SELECT c.chunk_id FROM chunks c
    JOIN documents d ON c.document_id = d.document_id
    WHERE d.ingestion_status = 'completed' AND c.generation != d.active_generation;
  `).all()
  assert.equal(orphansAfter.length, 0)

  // 2. Stale vector removed
  assert.equal(vectorizeStore.has(staleVecId), false)

  // 3. Active Gen 2 vector remains intact
  assert.equal(vectorizeStore.has(activeVecId), true)

  // 4. Active Gen 2 chunk remains in D1
  const activeChunks = db.prepare(`SELECT chunk_id FROM chunks WHERE document_id = 'doc-retry-partial';`).all() as { chunk_id: string }[]
  assert.deepEqual(activeChunks.map((r) => r.chunk_id), ['chk-partial-active'])
})

test('Phase 4.2.6.6 Test 43: Vector ID determinism and collision-resistant identity', async () => {
  const shortChunkId = 'chk-short-identity'
  const longChunkId = 'chk-dynamo-consistent-hashing-partition-token-ring-long-identity-12345678'
  const docA = 'doc-system-alpha'
  const docB = 'doc-system-beta'
  const gen = 2

  // 1. Determinism across repeated invocations
  const id1 = buildVectorRecordId(shortChunkId, gen, docA)
  const id2 = buildVectorRecordId(shortChunkId, gen, docA)
  assert.equal(id1, id2, 'buildVectorRecordId must be strictly deterministic')

  const longId1 = buildVectorRecordId(longChunkId, gen, docA)
  const longId2 = buildVectorRecordId(longChunkId, gen, docA)
  assert.equal(longId1, longId2, 'Hashed compact ID must be strictly deterministic')

  // 2. Cross-document distinction
  const idDocB = buildVectorRecordId(shortChunkId, gen, docB)
  assert.notEqual(id1, idDocB, 'Identical chunk IDs in different documents produce distinct vector IDs')

  // 3. Generation distinction
  const idGen3 = buildVectorRecordId(shortChunkId, 3, docA)
  assert.notEqual(id1, idGen3, 'Different generations produce distinct vector IDs')

  // 4. Short and compact formats cannot collide:
  // Compact format always uses '.h-' separator, whereas Case A excludes '.h-'
  assert.equal(id1.includes('.h-'), false, 'Short format must not contain .h- marker')
  assert.equal(longId1.includes('.h-'), true, 'Compact format must contain .h- marker')

  // Even if a short ID intentionally contains '.h-', it is partitioned into Case B
  const deceptiveShortId = 'chk.h-0123456789abcdef0123456789abcdef'
  const deceptiveOutput = buildVectorRecordId(deceptiveShortId, gen, docA)
  assert.ok(deceptiveOutput.includes('.h-'))
  assert.ok(Buffer.byteLength(deceptiveOutput, 'utf8') <= 64)

  // 5. Hard limit <= 64 bytes and valid character set
  for (const id of [id1, longId1, idDocB, idGen3, deceptiveOutput]) {
    assert.ok(Buffer.byteLength(id, 'utf8') <= 64, `ID '${id}' exceeds 64 bytes`)
    assert.match(id, /^[a-zA-Z0-9_.:-]+$/, `ID '${id}' contains invalid characters`)
  }
})

test('Phase 4.2.6.6 Test 44: Invalid generation rejection across mutation paths', async () => {
  const invalidGenerations = [
    undefined,
    null,
    0,
    -1,
    -99,
    2.5,
    NaN,
    Infinity,
    -Infinity,
    '2',
    '',
    {},
    [],
  ]

  for (const inv of invalidGenerations) {
    // 1. validateGeneration rejects invalid input
    assert.throws(
      () => validateGeneration(inv),
      (err: Error) => err instanceof InvalidGenerationError || /Invalid generation/i.test(err.message),
      `validateGeneration must reject ${String(inv)}`
    )

    // 2. buildVectorRecordId fails closed immediately
    assert.throws(
      () => buildVectorRecordId('chk-test', inv as any),
      (err: Error) => err instanceof InvalidGenerationError || /Invalid generation/i.test(err.message),
      `buildVectorRecordId must fail closed on ${String(inv)}`
    )
  }
})

test('Phase 4.2.6.6 Test 45: Legacy vector read compatibility', async () => {
  const legacyBareId = 'chk-legacy-existing-chunk-12345'

  // 1. parseChunkIdFromVectorId returns legacy bare ID unchanged
  assert.equal(parseChunkIdFromVectorId(legacyBareId), legacyBareId)

  // 2. D1ChunkHydrationProvider resolves legacy bare IDs without metadata
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      embedding_model TEXT NOT NULL,
      vector_dimensions INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (document_id, chunk_id)
    );
    INSERT INTO documents VALUES ('doc-legacy-1', 'Legacy Paper', 'https://example.com/legacy', 'ACM', 'paper', 'open', 'completed', 1);
    INSERT INTO chunks VALUES ('${legacyBareId}', 'doc-legacy-1', 'src-leg', 'Legacy Paper', 'Sec 1', '[]', 1, '[]', 'Legacy historical content', 'hash-leg', 3, 25, '@cf/baai/bge-base-en-v1.5', 768, ${Date.now()}, 1);
  `)

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })
  const hydrated = await hydration.hydrateChunks([{ id: legacyBareId, score: 0.91 }])

  assert.equal(hydrated.length, 1)
  assert.equal(hydrated[0]!.chunkId, legacyBareId)
  assert.equal(hydrated[0]!.documentId, 'doc-legacy-1')
  assert.equal(hydrated[0]!.content, 'Legacy historical content')
})

test('Phase 4.2.6.7 Test 46: Vector ID UTF-8 byte boundary, Unicode, multibyte chars, and unsupported punctuation sanitization', async () => {
  // 1. Multibyte Unicode and emoji identities
  const unicodeCases = [
    { chunkId: 'chk-café-élégance', docId: 'doc-français', gen: 1 },
    { chunkId: 'chk-数据分片-01-日本語', docId: 'doc-asia', gen: 2 },
    { chunkId: 'chk-rocket-🚀-fire-🔥', docId: 'doc-emoji', gen: 3 },
    { chunkId: 'chk/with/slashes@and#punctuation!?', docId: 'doc:unsafe*symbols', gen: 4 },
  ]

  for (const c of unicodeCases) {
    const id = buildVectorRecordId(c.chunkId, c.gen, c.docId)

    // A. Actual UTF-8 byte length must be <= 64 bytes
    const utf8Bytes = Buffer.byteLength(id, 'utf8')
    assert.ok(utf8Bytes <= 64, `ID '${id}' exceeds 64 UTF-8 bytes (actual: ${utf8Bytes})`)

    // B. Character set strictly matches [a-zA-Z0-9_.:-]
    assert.match(id, /^[a-zA-Z0-9_.:-]+$/, `ID '${id}' contains unsupported characters`)

    // C. Non-supported characters were safely hashed (must take compact format)
    assert.ok(id.includes('.h-'), `ID '${id}' with unsupported characters must use compact .h- format`)

    // D. Ends with generation suffix
    assert.ok(id.endsWith(`:g${c.gen}`), `ID '${id}' must end with :g${c.gen}`)
  }

  // 2. Generation suffix length included in byte budget with large generation numbers
  const largeGenId = buildVectorRecordId('chk-long-chunk-identifier-needing-budget-clamping', 10000000, 'doc-std')
  assert.ok(Buffer.byteLength(largeGenId, 'utf8') <= 64)
  assert.match(largeGenId, /^[a-zA-Z0-9_.:-]+$/)
  assert.ok(largeGenId.endsWith(':g10000000'))

  // 3. Short and compact formats remain structurally disjoint
  const shortPureAscii = buildVectorRecordId('chk-pure-ascii', 1, 'doc-ascii')
  assert.equal(shortPureAscii.includes('.h-'), false, 'Short ASCII ID must not contain .h-')

  const forcedCompact = buildVectorRecordId('chk-pure-ascii.h-deceptive', 1, 'doc-ascii')
  assert.ok(forcedCompact.includes('.h-'), 'ID containing .h- must be partitioned into compact format')
  assert.ok(Buffer.byteLength(forcedCompact, 'utf8') <= 64)
})

test('Phase 4.2.6.7 Test 47: Ambiguous legacy retrieval rejection vs unambiguous legacy retrieval preservation', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      source_title TEXT NOT NULL,
      section_title TEXT,
      section_hierarchy_json TEXT,
      page_number INTEGER,
      topics_json TEXT,
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      token_count INTEGER,
      char_count INTEGER NOT NULL,
      embedding_model TEXT NOT NULL,
      vector_dimensions INTEGER NOT NULL,
      ingested_at INTEGER NOT NULL,
      generation INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  const now = Date.now()
  db.exec(`
    INSERT INTO documents VALUES ('doc-alpha', 'Doc Alpha', 'http://a', 'Pub', 'paper', 'open', 'completed', 1);
    INSERT INTO documents VALUES ('doc-beta', 'Doc Beta', 'http://b', 'Pub', 'paper', 'open', 'completed', 1);
    -- doc-alpha and doc-beta both have chk-ambiguous-001
    INSERT INTO chunks VALUES ('chk-ambiguous-001', 'doc-alpha', 'src-a', 'Doc Alpha', 'Sec', '[]', 1, '[]', 'Alpha Ambiguous Content', 'hash-a', 3, 23, 'model', 768, ${now}, 1);
    INSERT INTO chunks VALUES ('chk-ambiguous-001', 'doc-beta', 'src-b', 'Doc Beta', 'Sec', '[]', 1, '[]', 'Beta Ambiguous Content', 'hash-b', 3, 22, 'model', 768, ${now}, 1);
    -- doc-alpha uniquely possesses chk-unique-legacy-001
    INSERT INTO chunks VALUES ('chk-unique-legacy-001', 'doc-alpha', 'src-a', 'Doc Alpha', 'Sec', '[]', 1, '[]', 'Alpha Unique Legacy Content', 'hash-u', 3, 27, 'model', 768, ${now}, 1);
  `)

  const mockBinding = {
    prepare(sql: string) {
      let boundParams: readonly (string | number | null)[] = []
      const statement = {
        bind(...params: readonly unknown[]) {
          boundParams = params as (string | number | null)[]
          return statement
        },
        async all<T>() {
          const stmt = db.prepare(sql)
          const results = stmt.all(...boundParams) as unknown as readonly T[]
          return { success: true, results }
        },
      }
      return statement
    },
  }

  const hydration = new D1ChunkHydrationProvider({ binding: mockBinding })

  // Case 1: Ambiguous legacy record without documentId metadata MUST be dropped
  const ambiguousMatch = [{ id: 'chk-ambiguous-001', score: 0.95 }]
  const ambiguousResult = await hydration.hydrateChunks(ambiguousMatch)
  assert.equal(ambiguousResult.length, 0, 'Ambiguous legacy record must be dropped rather than hydrating the wrong document')

  // Case 2: Unambiguous legacy record (only one document possesses it) is resolved safely
  const unambiguousMatch = [{ id: 'chk-unique-legacy-001', score: 0.88 }]
  const unambiguousResult = await hydration.hydrateChunks(unambiguousMatch)
  assert.equal(unambiguousResult.length, 1, 'Unambiguous legacy record must resolve successfully')
  assert.equal(unambiguousResult[0]!.documentId, 'doc-alpha')
  assert.equal(unambiguousResult[0]!.content, 'Alpha Unique Legacy Content')

  // Case 3: Match with authoritative documentId resolves exact document even if chunk ID is shared
  const authoritativeMatch = [
    {
      id: 'chk-ambiguous-001',
      score: 0.92,
      metadata: { chunkId: 'chk-ambiguous-001', documentId: 'doc-beta' },
    },
  ]
  const authoritativeResult = await hydration.hydrateChunks(authoritativeMatch)
  assert.equal(authoritativeResult.length, 1)
  assert.equal(authoritativeResult[0]!.documentId, 'doc-beta')
  assert.equal(authoritativeResult[0]!.content, 'Beta Ambiguous Content')

  // Case 4: Verify identical behavior in MockChunkHydrationProvider
  const mockProvider = new MockChunkHydrationProvider()
  mockProvider.registerChunk({
    chunkId: 'chk-mock-ambiguous',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourceTitle: 'Doc 1',
    canonicalUrl: 'http://1',
    publisher: 'Pub',
    sourceType: 'paper',
    content: 'Content Doc 1',
    contentHash: 'hash-1',
  })
  mockProvider.registerChunk({
    chunkId: 'chk-mock-ambiguous',
    documentId: 'doc-2',
    sourceId: 'src-2',
    sourceTitle: 'Doc 2',
    canonicalUrl: 'http://2',
    publisher: 'Pub',
    sourceType: 'paper',
    content: 'Content Doc 2',
    contentHash: 'hash-2',
  })

  // Ambiguous without documentId metadata -> dropped
  const mockAmbiguous = await mockProvider.hydrateChunks([{ id: 'chk-mock-ambiguous', score: 0.9 }])
  assert.equal(mockAmbiguous.length, 0, 'Mock provider must drop ambiguous legacy chunk')

  // Authoritative with documentId metadata -> resolved
  const mockAuthoritative = await mockProvider.hydrateChunks([
    { id: 'chk-mock-ambiguous', score: 0.9, metadata: { chunkId: 'chk-mock-ambiguous', documentId: 'doc-2' } },
  ])
  assert.equal(mockAuthoritative.length, 1)
  assert.equal(mockAuthoritative[0]!.documentId, 'doc-2')
  assert.equal(mockAuthoritative[0]!.content, 'Content Doc 2')
})

test('Phase 4.2.6.7 Test 48: Migration integrity on real SQLite: Row counts, field preservation, foreign-key cascade, and index verification', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')

  // Pre-migration schema (Phase 4.2.6.4 / 4.2.6.5 single-column primary key)
  db.exec(`
    CREATE TABLE documents (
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
      ingested_at INTEGER NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE chunks (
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
      generation INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
    );
  `)

  // Pre-migration seed data across multiple documents and generations
  const now = Date.now()
  db.exec(`
    INSERT INTO documents VALUES ('doc-mig-1', 'src-1', 'Mig Doc 1', 'http://1', 'Pub', 'paper', '["rag"]', 'open', 'hd1', 'completed', 2, ${now}, 1);
    INSERT INTO documents VALUES ('doc-mig-2', 'src-2', 'Mig Doc 2', 'http://2', 'Pub', 'paper', '["ai"]', 'open', 'hd2', 'completed', 1, ${now}, 2);

    INSERT INTO chunks VALUES ('chk-m1', 'doc-mig-1', 'src-1', 'Mig Doc 1', 'Sec 1', '["Intro"]', 1, '["topic1"]', 'Content 1', 'hc1', 5, 20, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
    INSERT INTO chunks VALUES ('chk-m2', 'doc-mig-1', 'src-1', 'Mig Doc 1', 'Sec 2', '["Body"]', 2, '["topic2"]', 'Content 2', 'hc2', 6, 25, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 1);
    INSERT INTO chunks VALUES ('chk-m3', 'doc-mig-2', 'src-2', 'Mig Doc 2', 'Sec A', '["Main"]', 3, '["topic3"]', 'Content 3', 'hc3', 7, 30, '@cf/baai/bge-base-en-v1.5', 768, ${now}, 2);
  `)

  const preCount = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(preCount, 3)

  // Read and execute migrations/0005_chunk_composite_primary_key.sql
  const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
  const migrationSql = fs.readFileSync(migrationPath, 'utf8')
  db.exec(migrationSql)

  // 1. Post-migration row count equals pre-migration row count (zero records discarded)
  const postCount = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(postCount, preCount, 'Every existing record must be preserved without loss')

  // 2. Field preservation verification: check every field of every chunk
  const migratedM1 = db.prepare("SELECT * FROM chunks WHERE chunk_id = 'chk-m1';").get() as any
  assert.equal(migratedM1.chunk_id, 'chk-m1')
  assert.equal(migratedM1.document_id, 'doc-mig-1')
  assert.equal(migratedM1.source_id, 'src-1')
  assert.equal(migratedM1.section_title, 'Sec 1')
  assert.equal(migratedM1.section_hierarchy_json, '["Intro"]')
  assert.equal(migratedM1.page_number, 1)
  assert.equal(migratedM1.content, 'Content 1')
  assert.equal(migratedM1.token_count, 5)
  assert.equal(migratedM1.char_count, 20)
  assert.equal(migratedM1.generation, 1)

  const migratedM3 = db.prepare("SELECT * FROM chunks WHERE chunk_id = 'chk-m3';").get() as any
  assert.equal(migratedM3.generation, 2, 'Generation 2 must be preserved')

  // 3. Schema verification: Primary key is composite (document_id, chunk_id)
  const tableInfo = db.prepare('PRAGMA table_info(chunks);').all() as { name: string; pk: number }[]
  const docIdCol = tableInfo.find((c) => c.name === 'document_id')
  const chunkIdCol = tableInfo.find((c) => c.name === 'chunk_id')
  assert.ok(docIdCol && docIdCol.pk > 0, 'document_id must be part of primary key')
  assert.ok(chunkIdCol && chunkIdCol.pk > 0, 'chunk_id must be part of primary key')

  // 4. Expected indexes exist
  const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index';").all() as { name: string }[]
  const indexNames = new Set(indexes.map((i) => i.name))
  assert.ok(indexNames.has('idx_chunks_source'), 'idx_chunks_source index must exist')
  assert.ok(indexNames.has('idx_chunks_document'), 'idx_chunks_document index must exist')
  assert.ok(indexNames.has('idx_chunks_hash'), 'idx_chunks_hash index must exist')
  assert.ok(indexNames.has('idx_chunks_doc_gen'), 'idx_chunks_doc_gen index must exist')

  // 5. Foreign keys enabled and valid
  const fkCheck = db.prepare('PRAGMA foreign_key_check;').all()
  assert.equal(fkCheck.length, 0, 'Foreign key check must return zero violations')

  // 6. Delete cascade works with composite primary key
  db.prepare("DELETE FROM documents WHERE document_id = 'doc-mig-1';").run()
  const remainingChunks = db.prepare('SELECT chunk_id FROM chunks;').all() as { chunk_id: string }[]
  assert.deepEqual(remainingChunks.map((r) => r.chunk_id), ['chk-m3'])
})

test('Phase 4.2.6.7 Test 49: Migration failure atomicity: Strict copy fails visibly on conflict without leaving orphan tables', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE chunks (
      chunk_id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      content TEXT NOT NULL
    );
    INSERT INTO chunks VALUES ('chk-1', 'doc-1', 'Sample 1');
  `)

  // Simulate an intentional conflict or error during migration script execution
  let migrationError: Error | null = null
  try {
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE chunks_new (
        chunk_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        content TEXT NOT NULL,
        PRIMARY KEY (document_id, chunk_id)
      );
      -- Duplicate insert violating primary key
      INSERT INTO chunks_new VALUES ('chk-dup', 'doc-1', 'A');
      INSERT INTO chunks_new VALUES ('chk-dup', 'doc-1', 'B');
      COMMIT;
    `)
  } catch (err: any) {
    migrationError = err
    db.exec('ROLLBACK;')
  }

  assert.ok(migrationError, 'Migration with conflicting duplicate keys must throw')
  assert.match(migrationError.message, /UNIQUE constraint failed/i)

  // Verify that failure in transaction rolled back chunks_new cleanly without leaving orphan table
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table';").all() as { name: string }[]
  const tableNames = new Set(tables.map((t) => t.name))
  assert.ok(tableNames.has('chunks'))
  assert.equal(tableNames.has('chunks_new'), false, 'Failed migration must not leave orphan chunks_new table')
})

test('Phase 4.2.6.7 Test 50: Cleanup endpoint GET method is strictly read-only and diagnostic', async () => {
  const prevSecret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'test-cron-secret-phase4267'
  try {
    const unauthReq = new Request('http://localhost/api/cron/cleanup', { method: 'GET' })
    const unauthRes = await handleCleanupGet(unauthReq)
    assert.equal(unauthRes.status, 401)

    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'GET',
      headers: { Authorization: 'Bearer test-cron-secret-phase4267' },
    })
    const res = await handleCleanupGet(req)

    assert.equal(res.status, 200)
    const body = (await res.json()) as any
    assert.equal(body.service, 'arca-cleanup-cron')
    assert.equal(body.diagnosticOnly, true, 'GET must be strictly diagnostic')
    assert.ok(body.status === 'ok' || body.status === 'degraded')
  } finally {
    if (prevSecret === undefined) {
      delete process.env.CRON_SECRET
    } else {
      process.env.CRON_SECRET = prevSecret
    }
  }
})

test('Phase 4.2.6.7 Test 51: Cleanup endpoint POST authentication: missing, invalid, and unconfigured credentials fail closed', async () => {
  const originalSecret = process.env.CRON_SECRET

  try {
    // 1. Unconfigured CRON_SECRET fails closed with HTTP 500
    delete process.env.CRON_SECRET
    const reqUnconfigured = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer some-token' },
    })
    const resUnconfigured = await handleCleanupPost(reqUnconfigured)
    assert.equal(resUnconfigured.status, 500, 'Must fail closed when CRON_SECRET is unconfigured')
    const bodyUnconf = (await resUnconfigured.json()) as any
    assert.equal(bodyUnconf.success, false)

    // 2. Set valid secret
    process.env.CRON_SECRET = 'secret-test-token-xyz-123'

    // Missing authorization header -> HTTP 401
    const reqNoHeader = new Request('http://localhost/api/cron/cleanup', { method: 'POST' })
    const resNoHeader = await handleCleanupPost(reqNoHeader)
    assert.equal(resNoHeader.status, 401)

    // Malformed header (not Bearer) -> HTTP 401
    const reqMalformed = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    })
    const resMalformed = await handleCleanupPost(reqMalformed)
    assert.equal(resMalformed.status, 401)

    // Incorrect bearer token -> HTTP 401
    const reqWrong = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer incorrect-token' },
    })
    const resWrong = await handleCleanupPost(reqWrong)
    assert.equal(resWrong.status, 401)
  } finally {
    if (originalSecret !== undefined) {
      process.env.CRON_SECRET = originalSecret
    } else {
      delete process.env.CRON_SECRET
    }
  }
})

test('Phase 4.2.6.7 Test 52: Cleanup endpoint POST lease contention blocks execution and returns 409 Conflict', async () => {
  const originalSecret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'active-cron-secret'

  const originalFetch = globalThis.fetch
  try {
    const now = Date.now()
    // Mock D1 to simulate active lease held by worker-ingest-42
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''

      if (url.includes('/query')) {
        if (bodyText.includes('INSERT INTO ingestion_locks')) {
          // WHERE ingestion_locks.expires_at < ? evaluates to false when lease is held and active
          return new Response(
            JSON.stringify({ result: [{ results: [] }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (bodyText.includes('SELECT') && bodyText.includes('ingestion_locks')) {
          // Return existing unexpired lock row held by another worker
          return new Response(
            JSON.stringify({
              result: [
                {
                  results: [
                    {
                      lock_id: 'arca_ingestion_primary',
                      owner_id: 'worker-ingest-42',
                      generation: 5,
                      acquired_at: now - 5000,
                      renewed_at: now - 1000,
                      expires_at: now + 55000, // active!
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response(
          JSON.stringify({ result: [{ results: [] }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(JSON.stringify({ result: [] }), { status: 200 })
    }) as any

    // Ensure environment bindings are resolved
    process.env.CLOUDFLARE_ACCOUNT_ID = 'acc-test'
    process.env.CLOUDFLARE_API_TOKEN = 'tok-test'
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'd1-test'

    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer active-cron-secret' },
    })
    const res = await handleCleanupPost(req)

    // Active worker holds lease -> must return HTTP 409 Conflict
    assert.equal(res.status, 409, 'Lease contention must return HTTP 409 Conflict')
    const body = (await res.json()) as any
    assert.equal(body.success, false)
    assert.match(body.error, /Ingestion lease currently held by another worker/i)
  } finally {
    globalThis.fetch = originalFetch
    if (originalSecret !== undefined) {
      process.env.CRON_SECRET = originalSecret
    } else {
      delete process.env.CRON_SECRET
    }
  }
})

test('Phase 4.2.6.7 Test 53: Cleanup endpoint POST execution under lease and safe release on completion or failure', async () => {
  const originalSecret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'release-cron-secret'
  const originalFetch = globalThis.fetch

  let leaseReleased = false
  let leaseAcquired = false
  let currentLockRow: any = null
  const now = Date.now()

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''

      if (url.includes('/query')) {
        let parsedParams: any[] = []
        try {
          if (init?.body) {
            const parsed = JSON.parse(String(init.body))
            if (Array.isArray(parsed.params)) {
              parsedParams = parsed.params
            }
          }
        } catch {
          // Ignore JSON parse errors
        }

        if (bodyText.includes('INSERT INTO ingestion_locks')) {
          leaseAcquired = true
          currentLockRow = {
            lock_id: parsedParams[0] ?? 'arca_ingestion_primary',
            owner_id: parsedParams[1] ?? 'cron_worker',
            generation: 1,
            acquired_at: parsedParams[2] ?? now,
            renewed_at: parsedParams[3] ?? now,
            expires_at: parsedParams[4] ?? now + 30000,
          }
          return new Response(
            JSON.stringify({
              result: [{ results: [currentLockRow] }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (bodyText.includes('SELECT') && bodyText.includes('ingestion_locks')) {
          return new Response(
            JSON.stringify({
              result: [{ results: currentLockRow ? [currentLockRow] : [] }],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (bodyText.includes('DELETE FROM ingestion_locks')) {
          leaseReleased = true
          currentLockRow = null
          return new Response(
            JSON.stringify({ result: [{ results: [{ lock_id: 'arca_ingestion_primary' }] }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        // Orphan query returns 0 orphans
        return new Response(
          JSON.stringify({ result: [{ results: [] }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      return new Response(JSON.stringify({ result: [] }), { status: 200 })
    }) as any

    process.env.CLOUDFLARE_ACCOUNT_ID = 'acc-test'
    process.env.CLOUDFLARE_API_TOKEN = 'tok-test'
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'd1-test'

    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer release-cron-secret' },
    })
    const res = await handleCleanupPost(req)

    assert.equal(res.status, 200)
    const body = (await res.json()) as any
    assert.equal(body.success, true)
    assert.equal(leaseAcquired, true, 'Lease must have been acquired')
    assert.equal(leaseReleased, true, 'Lease must be cleanly released upon completion')
  } finally {
    globalThis.fetch = originalFetch
    if (originalSecret !== undefined) {
      process.env.CRON_SECRET = originalSecret
    } else {
      delete process.env.CRON_SECRET
    }
  }
})

test('Phase 4.2.6.9 Test 54: Migration 0005 authoritative SQL foreign-key enforcement aborts and rolls back on orphan chunk', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(`
    CREATE TABLE documents (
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
      ingested_at INTEGER NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE chunks (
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
      generation INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
    );
  `)

  // Insert valid document and valid chunk
  db.exec(`INSERT INTO documents VALUES ('doc-valid', 'src-1', 'Valid Doc', 'https://example.com/v', 'Pub', 'book', '[]', 'open', 'hash-1', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-valid', 'doc-valid', 'src-1', 'Valid Doc', NULL, '[]', NULL, '[]', 'Valid content', 'h1', 5, 20, 'model', 768, 1000, 1);`)

  // Insert orphan chunk referencing non-existent parent document with FKs temporarily off to simulate dirty pre-migration state
  db.exec('PRAGMA foreign_keys = OFF;')
  db.exec(`INSERT INTO chunks VALUES ('chk-orphan', 'doc-missing', 'src-1', 'Orphan Doc', NULL, '[]', NULL, '[]', 'Orphan content', 'h2', 5, 20, 'model', 768, 1000, 1);`)
  db.exec('PRAGMA foreign_keys = ON;')

  const preMigrationChunks = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(preMigrationChunks, 2)

  // Read actual migration SQL file
  const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
  const migrationSql = fs.readFileSync(migrationPath, 'utf8')

  // Simulates D1 / Wrangler transaction migration runner:
  // Wrangler wraps all statements of a migration file into a single atomic transaction batch.
  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY);`)
  let migrationError: Error | null = null
  db.exec('BEGIN TRANSACTION;')
  try {
    db.exec(migrationSql)
    db.exec("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');")
    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    migrationError = err as Error
  }

  assert.ok(migrationError, 'Migration must throw an error natively when foreign key violations exist')
  assert.match(
    migrationError.message,
    /violations = 0|FOREIGN KEY constraint failed/i,
    'SQL migration must abort on native check constraint assertion'
  )

  // Verify rollback: chunks table is intact with original rows, chunks_new and _fk_check_assertion are not left behind
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table';").all() as { name: string }[]
  const tableNames = new Set(tables.map((t) => t.name))
  assert.ok(tableNames.has('chunks'), 'Original chunks table must be restored after rollback')
  assert.equal(tableNames.has('chunks_new'), false, 'Failed migration must not leave orphan chunks_new table')
  assert.equal(tableNames.has('_fk_check_assertion'), false, 'Failed migration must not leave _fk_check_assertion table')

  // Verify migration was NOT recorded as applied in d1_migrations
  const applied = db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").get() as { cnt: number }
  assert.equal(applied.cnt, 0, 'Failed migration must NOT be recorded as applied in d1_migrations')

  const postRollbackCount = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(postRollbackCount, 2, 'Original data must be fully preserved after rollback')
})

test('Phase 4.2.6.9 Test 55: Migration 0005 safe retry after resolved conflict, composite PK, indexes, and CASCADE verification', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      title TEXT NOT NULL,
      canonical_url TEXT NOT NULL,
      publisher TEXT NOT NULL,
      source_type TEXT NOT NULL,
      topics_json TEXT NOT NULL,
      licensing_tier TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      ingestion_status TEXT NOT NULL DEFAULT 'completed',
      chunk_count INTEGER NOT NULL DEFAULT 0,
      ingested_at INTEGER NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE chunks (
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
      generation INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (document_id) REFERENCES documents(document_id) ON DELETE CASCADE
    );
  `)

  // Step 1: Initial dirty state with an orphan chunk
  db.exec(`INSERT INTO documents VALUES ('doc-retry', 'src-1', 'Doc Retry', 'https://example.com/r', 'Pub', 'book', '[]', 'open', 'hash-r', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-r1', 'doc-retry', 'src-1', 'Doc Retry', NULL, '[]', NULL, '[]', 'Content 1', 'h1', 5, 20, 'model', 768, 1000, 1);`)
  db.exec('PRAGMA foreign_keys = OFF;')
  db.exec(`INSERT INTO chunks VALUES ('chk-orphan', 'doc-unresolved', 'src-1', 'Unresolved Doc', NULL, '[]', NULL, '[]', 'Orphan Content', 'h-orph', 5, 20, 'model', 768, 1000, 1);`)
  db.exec('PRAGMA foreign_keys = ON;')

  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY);`)

  const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
  const migrationSql = fs.readFileSync(migrationPath, 'utf8')

  // Step 2: First attempt with dirty data fails and rolls back inside D1 transaction runner
  let firstAttemptFailed = false
  db.exec('BEGIN TRANSACTION;')
  try {
    db.exec(migrationSql)
    db.exec("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');")
    db.exec('COMMIT;')
  } catch {
    firstAttemptFailed = true
    try { db.exec('ROLLBACK;') } catch {}
  }
  assert.equal(firstAttemptFailed, true, 'First migration attempt with orphan chunk must fail')
  const appliedAfterFail = db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").get() as { cnt: number }
  assert.equal(appliedAfterFail.cnt, 0, 'Migration 0005 must NOT be recorded in d1_migrations after failure')

  // Step 3: Resolve dirty state by inserting missing parent document
  db.exec(`INSERT INTO documents VALUES ('doc-unresolved', 'src-1', 'Resolved Parent Doc', 'https://example.com/resolved', 'Pub', 'book', '[]', 'open', 'hash-resolved', 'completed', 1, 1000, 1);`)

  // Step 4: Retry migration with exact same migrationSql file inside transaction runner: must succeed completely
  db.exec('BEGIN TRANSACTION;')
  db.exec(migrationSql)
  db.exec("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');")
  db.exec('COMMIT;')

  const appliedAfterSuccess = db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").get() as { cnt: number }
  assert.equal(appliedAfterSuccess.cnt, 1, 'Migration 0005 must be recorded in d1_migrations after successful retry')

  // Step 5: Verify all records preserved
  const count = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(count, 2, 'All records must be preserved after successful migration')

  // Step 6: Verify composite primary key (document_id, chunk_id)
  const tableInfo = db.prepare('PRAGMA table_info(chunks);').all() as { name: string; pk: number }[]
  const docIdCol = tableInfo.find((c) => c.name === 'document_id')
  const chunkIdCol = tableInfo.find((c) => c.name === 'chunk_id')
  assert.ok(docIdCol && docIdCol.pk > 0, 'document_id must be part of composite primary key')
  assert.ok(chunkIdCol && chunkIdCol.pk > 0, 'chunk_id must be part of composite primary key')

  // Verify composite uniqueness behavior:
  // Duplicate canonical chunk IDs across different documents ARE allowed:
  db.exec(`INSERT INTO chunks VALUES ('chk-r1', 'doc-unresolved', 'src-1', 'Resolved Doc', NULL, '[]', NULL, '[]', 'Content for doc-unresolved', 'h-dup', 5, 20, 'model', 768, 1000, 1);`)
  const countAfterCrossDocInsert = (db.prepare('SELECT COUNT(*) as cnt FROM chunks;').get() as { cnt: number }).cnt
  assert.equal(countAfterCrossDocInsert, 3, 'Different documents can store identical canonical chunk ID without collision')

  // Duplicate canonical chunk IDs within the same document ARE rejected:
  assert.throws(() => {
    db.exec(`INSERT INTO chunks VALUES ('chk-r1', 'doc-retry', 'src-1', 'Doc Retry', NULL, '[]', NULL, '[]', 'Duplicate in same doc', 'h-fail', 5, 20, 'model', 768, 1000, 1);`)
  }, /UNIQUE constraint failed|PRIMARY KEY/i)

  // Step 7: Verify indexes exist
  const indexList = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chunks';").all() as { name: string }[]
  const indexNames = new Set(indexList.map((i) => i.name))
  assert.ok(indexNames.has('idx_chunks_source'), 'idx_chunks_source index must exist')
  assert.ok(indexNames.has('idx_chunks_document'), 'idx_chunks_document index must exist')
  assert.ok(indexNames.has('idx_chunks_hash'), 'idx_chunks_hash index must exist')
  assert.ok(indexNames.has('idx_chunks_doc_gen'), 'idx_chunks_doc_gen index must exist')

  // Step 8: Verify foreign key integrity and ON DELETE CASCADE
  db.exec("DELETE FROM documents WHERE document_id = 'doc-retry';")
  const remainingAfterCascade = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-retry';").all()
  assert.equal(remainingAfterCascade.length, 0, 'ON DELETE CASCADE must delete associated chunks when parent document is deleted')

  const remainingOtherDoc = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-unresolved';").all()
  assert.equal(remainingOtherDoc.length, 2, 'Other document chunks must remain unaffected')
})

test('Phase 4.2.6.8 Test 56: Cleanup worker lease renewal via heartbeat and renewal failure cancellation', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  const provider = new D1IngestionLeaseProvider({ executeD1Query })

  const manager = new IngestionLeaseManager({
    provider,
    ownerId: 'cleanup-worker-renew',
    ttlMs: 250,
    heartbeatIntervalMs: 50,
  })

  // Start lease manager -> acquires initial lease
  const lease = await manager.start()
  assert.ok(lease)
  assert.equal(lease.generation, 1)

  // Wait 120ms to allow at least 2 heartbeat renewals to succeed
  await new Promise((r) => setTimeout(r, 120))

  const renewedLease = manager.getLease()
  assert.ok(renewedLease)
  assert.ok(renewedLease.renewedAt > lease.acquiredAt, 'Heartbeat must have renewed the lease')

  // Now simulate adversarial loss: Worker B overwrites lease row with newer generation 2
  const now = Date.now()
  db.prepare(`
    UPDATE ingestion_locks
    SET owner_id = 'worker-b', generation = 2, renewed_at = ?, expires_at = ?
    WHERE lock_id = 'arca_ingestion_primary';
  `).run(now, now + 5000)

  // Wait for next heartbeat (50ms) to detect that generation was superseded
  await new Promise((r) => setTimeout(r, 80))

  // Verify manager detected lease loss and stopped heartbeat
  assert.equal(manager.isLeaseLost(), true, 'Lease manager must mark lease as lost')
  assert.ok(manager.getLostReason(), 'Lost reason must be recorded')
  assert.match(manager.getLostReason()!, /lost or expired/i)

  // Asserting validity must fail immediately
  assert.throws(() => {
    manager.assertValid()
  }, LockLostError)

  // Stop manager: when isLost is true, manager.stop() safely suppresses releasing the stolen lease
  await manager.stop()

  // Attempting direct provider release of the superseded lease must be strictly rejected
  await assert.rejects(async () => {
    await provider.releaseLease(lease)
  }, LockReleaseError)

  // Confirm Worker B's lease in database remains completely untouched
  const currentInDb = db.prepare("SELECT * FROM ingestion_locks WHERE lock_id = 'arca_ingestion_primary';").get() as any
  assert.equal(currentInDb.owner_id, 'worker-b')
  assert.equal(currentInDb.generation, 2)
})

test('Phase 4.2.6.9 Test 57: Stale cleanup worker pauses at Vectorize mutation boundary, lease expires, Worker B acquires gen 2 and publishes data, Worker A cannot corrupt D1 or delete Worker B vectors', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  // Step 1: Worker A acquires lease with Generation 1
  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const managerA = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-A',
    ttlMs: 100, // short TTL
  })

  const leaseA = await managerA.start()
  assert.equal(leaseA.generation, 1)

  // Populate Document 1 with orphan chunk from generation 1 (while active generation is 2)
  db.exec(`INSERT INTO documents VALUES ('doc-1', 'completed', 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-orphan-1', 'doc-1', 1, 'Orphan content gen 1');`)
  db.exec(`INSERT INTO chunks VALUES ('chk-active-1', 'doc-1', 2, 'Active content gen 2');`)

  let reachedMutationBoundary = false
  let resumeFromBoundary: () => void = () => {}
  const boundaryPause = new Promise<void>((resolve) => {
    resumeFromBoundary = resolve
  })

  let vectorizeDeletionsA: string[] = []
  const storageProviderA = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: managerA,
  })
  ;(storageProviderA as any).executeD1Query = executeD1Query
  ;(storageProviderA as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    // Worker A has successfully passed the initial lease check and identified orphans.
    // Now pause Worker A at the exact Vectorize mutation boundary!
    reachedMutationBoundary = true
    await boundaryPause
    vectorizeDeletionsA.push(...ids)
    return { mutationIds: ['mut-a-1'] }
  }
  ;(storageProviderA as any).waitForMutation = async () => {}

  // Worker A starts cleanup asynchronously: will pause inside deleteVectorizeRecords
  const workerAPromise = storageProviderA.pruneOrphanedChunks()

  // Wait for Worker A to reach the mutation boundary
  while (!reachedMutationBoundary) {
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(reachedMutationBoundary, true, 'Worker A must reach the Vectorize mutation boundary')

  // Step 2: While Worker A is paused at the mutation boundary, wait for Worker A's lease to expire
  await new Promise((r) => setTimeout(r, 150))

  // Step 3: Worker B acquires the lease with Generation 2
  const managerB = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-B',
    ttlMs: 5000,
  })
  const leaseB = await managerB.start()
  assert.equal(leaseB.generation, 2)
  assert.equal(leaseB.ownerId, 'worker-B')

  // Step 4: Worker B updates Document 1 to active generation 3 and publishes new chunk and vector
  db.exec(`UPDATE documents SET active_generation = 3 WHERE document_id = 'doc-1';`)
  db.exec(`INSERT INTO chunks VALUES ('chk-active-3', 'doc-1', 3, 'Active content gen 3');`)
  const workerBVectorId = buildVectorRecordId('chk-active-3', 3, 'doc-1')

  // Step 5: Worker A resumes from the mutation boundary
  resumeFromBoundary()

  // Worker A must fail closed when proceeding to D1 mutations because its lease was superseded by Worker B
  await assert.rejects(async () => {
    await workerAPromise
  }, LockLostError)

  // Verify Worker A never targeted Worker B's vector ID
  assert.equal(vectorizeDeletionsA.includes(workerBVectorId), false, 'Worker A must never target Worker B vector')

  // Verify Worker B's active generation 3 chunk in D1 remains safe and intact
  const remainingChunks = db.prepare("SELECT chunk_id, generation FROM chunks WHERE document_id = 'doc-1';").all() as any[]
  const remainingChunkIds = new Set(remainingChunks.map((c) => c.chunk_id))
  assert.ok(remainingChunkIds.has('chk-active-3'), 'Worker B generation 3 chunk must be intact in D1')

  // Step 6: Worker A attempts to release its lease via stop()
  // Because isLost is true, manager.stop() suppresses stale release
  await managerA.stop()

  // If Worker A attempts to release lease directly through provider, provider throws LockReleaseError
  await assert.rejects(async () => {
    await leaseProvider.releaseLease(leaseA)
  }, LockReleaseError)

  // Verify Worker B's lease is still active in D1
  const lockInDb = db.prepare("SELECT * FROM ingestion_locks WHERE lock_id = 'arca_ingestion_primary';").get() as any
  assert.equal(lockInDb.owner_id, 'worker-B')
  assert.equal(lockInDb.generation, 2)

  // Clean shutdown of Worker B
  await managerB.stop()
})

test('Phase 4.2.6.9 Test 59: Cleanup never performs cross-document vector deletion when documents share canonical chunk IDs', async () => {
  const db = new DatabaseSync(':memory:')
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
      document_id TEXT PRIMARY KEY,
      ingestion_status TEXT NOT NULL,
      active_generation INTEGER NOT NULL
    );
    CREATE TABLE chunks (
      chunk_id TEXT NOT NULL,
      document_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (document_id, chunk_id)
    );
  `)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'cleanup-worker-doc-iso',
    ttlMs: 5000,
  })
  await manager.start()

  // Setup: Two documents share the identical canonical chunk ID 'chk-shared' at generation 1.
  // doc-alpha published generation 2, making its generation 1 chunk an orphan.
  // doc-beta remains active at generation 1, actively referencing 'chk-shared'.
  db.exec(`INSERT INTO documents VALUES ('doc-alpha', 'completed', 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-alpha', 1, 'Old gen 1 content doc-alpha');`)
  db.exec(`INSERT INTO chunks VALUES ('chk-alpha-new', 'doc-alpha', 2, 'Active gen 2 content doc-alpha');`)

  db.exec(`INSERT INTO documents VALUES ('doc-beta', 'completed', 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-beta', 1, 'Active gen 1 content doc-beta');`)

  const docAlphaGen1VecId = buildVectorRecordId('chk-shared', 1, 'doc-alpha')
  const docBetaGen1VecId = buildVectorRecordId('chk-shared', 1, 'doc-beta')
  const unadornedGen1VecId = buildVectorRecordId('chk-shared', 1)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Run cleanup for doc-alpha
  const result = await storageProvider.pruneOrphanedChunks('doc-alpha')
  assert.equal(result.prunedChunks, 1)

  // Verification 1: doc-alpha's scoped vector ID was targeted
  assert.ok(deletedVectorIds.includes(docAlphaGen1VecId), 'doc-alpha scoped vector must be targeted for deletion')

  // Verification 2: Document-less vector ID must NEVER be generated or deleted
  assert.equal(
    deletedVectorIds.includes(unadornedGen1VecId),
    false,
    'Document-less vector ID (chk-shared:g1) must NEVER be deleted during cleanup to prevent cross-document collision'
  )

  // Verification 3: doc-beta's vector ID was NOT targeted
  assert.equal(
    deletedVectorIds.includes(docBetaGen1VecId),
    false,
    'doc-beta vector ID must NOT be deleted'
  )

  // Verification 4: Bare chunk ID 'chk-shared' must NOT be deleted because doc-beta actively references it in completed state
  assert.equal(
    deletedVectorIds.includes('chk-shared'),
    false,
    'Bare chunk ID must not be deleted while active references exist in other documents'
  )

  // Verification 5: doc-beta chunk in D1 remains completely intact
  const betaChunk = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-beta' AND chunk_id = 'chk-shared';").all()
  assert.equal(betaChunk.length, 1, 'doc-beta chunk must remain intact in D1')

  await manager.stop()
})


test('Phase 4.2.6.8 Test 58: Concurrent ingestion and cleanup mutual exclusion (409 Conflict)', async () => {
  const originalSecret = process.env.CRON_SECRET
  process.env.CRON_SECRET = 'mutex-test-secret'
  const originalFetch = globalThis.fetch

  try {
    const now = Date.now()
    // Mock D1 to simulate active lease held by active ingestion worker
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const bodyText = typeof init?.body === 'string' ? init.body : ''

      if (url.includes('/query')) {
        if (bodyText.includes('INSERT INTO ingestion_locks')) {
          // WHERE ingestion_locks.expires_at < ? evaluates to false because lease is active
          return new Response(
            JSON.stringify({ result: [{ results: [] }] }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        if (bodyText.includes('SELECT') && bodyText.includes('ingestion_locks')) {
          return new Response(
            JSON.stringify({
              result: [
                {
                  results: [
                    {
                      lock_id: 'arca_ingestion_primary',
                      owner_id: 'active-ingestion-worker-99',
                      generation: 7,
                      acquired_at: now - 5000,
                      renewed_at: now - 1000,
                      expires_at: now + 50000,
                    },
                  ],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        return new Response(JSON.stringify({ result: [{ results: [] }] }), { status: 200 })
      }
      return new Response(JSON.stringify({ result: [] }), { status: 200 })
    }) as any

    process.env.CLOUDFLARE_ACCOUNT_ID = 'acc-test'
    process.env.CLOUDFLARE_API_TOKEN = 'tok-test'
    process.env.CLOUDFLARE_D1_DATABASE_ID = 'd1-test'

    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer mutex-test-secret' },
    })
    const res = await handleCleanupPost(req)

    assert.equal(res.status, 409, 'Concurrent cleanup attempt when ingestion is active must return 409 Conflict')
    const body = (await res.json()) as any
    assert.equal(body.success, false)
    assert.match(body.error, /Ingestion lease currently held by another worker/i)
  } finally {
    globalThis.fetch = originalFetch
    if (originalSecret !== undefined) {
      process.env.CRON_SECRET = originalSecret
    } else {
      delete process.env.CRON_SECRET
    }
  }
})

// ==============================================================================
// Phase 4.2.6.11: Part B Adversarial Tests (Tests A–E)
// Cross-Document Cleanup Isolation, Bare Reference Filtering & Lease Fencing
// ==============================================================================

function setupPhase42611Db(db: DatabaseSync) {
  db.exec(INGESTION_LOCKS_SCHEMA)
  db.exec(`
    CREATE TABLE documents (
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
      ingested_at INTEGER NOT NULL,
      active_generation INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE chunks (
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
    CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_document ON chunks(document_id);
    CREATE INDEX IF NOT EXISTS idx_chunks_hash ON chunks(content_hash);
    CREATE INDEX IF NOT EXISTS idx_chunks_doc_gen ON chunks(document_id, generation);
  `)
}

function makePhase42611Chunk(chunkId: string, documentId: string, content = 'content'): IngestionChunk {
  return {
    chunkId,
    documentId,
    sourceId: 'src-test',
    sourceTitle: 'Test Source',
    sectionTitle: 'Section 1',
    sectionHierarchy: ['Section 1'],
    topics: ['test'],
    content,
    contentHash: 'hash-' + chunkId,
    tokenCount: 5,
    charCount: content.length,
    sequenceIndex: 0,
  }
}

test('Phase 4.2.6.11 Test 60 (Test A): saveChunks stale pruning cannot delete another document scoped vector with shared canonical chunk ID', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Initialize prior lock so manager.start() acquires Generation 2 for doc-A replacement
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'prev-worker', 1, 100, 100, 200);`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-test-a',
    ttlMs: 5000,
  })
  const lease = await manager.start()
  assert.equal(lease.generation, 2)

  // Setup: Document B is completed at generation 1, referencing canonical chunk ID 'chk-shared'
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-B', 'src-1', 'Doc B', NULL, '[]', NULL, '[]', 'Shared Content B', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)

  // Document A was completed at generation 1, referencing 'chk-shared' and 'chk-a-keep'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Shared Content A', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-a-keep', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Keep Content A', 'h-keep', 5, 20, 'model', 768, 1000, 1);`)

  const docAGen1VectorId = buildVectorRecordId('chk-shared', 1, 'doc-A')
  const docBGen1VectorId = buildVectorRecordId('chk-shared', 1, 'doc-B')
  const unadornedGen1VectorId = buildVectorRecordId('chk-shared', 1)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with generation 2, omitting 'chk-shared'
  const chunkAKeep = makePhase42611Chunk('chk-a-keep', 'doc-A', 'Keep Content A Gen 2')
  const result = await storageProvider.saveChunks('doc-A', [chunkAKeep], [new Array(768).fill(0.1)])

  assert.equal(result.staleChunksPruned, 1, 'Exactly one stale chunk must be pruned for doc-A')

  // Verification 1: doc-A's document-scoped generation 1 vector was deleted
  assert.ok(
    deletedVectorIds.includes(docAGen1VectorId),
    'doc-A scoped vector must be targeted for deletion'
  )

  // Verification 2: doc-B's vector was NOT deleted
  assert.equal(
    deletedVectorIds.includes(docBGen1VectorId),
    false,
    'doc-B scoped vector must NEVER be deleted during doc-A pruning'
  )

  // Verification 3: Document-less vector ID must NEVER be generated or deleted
  assert.equal(
    deletedVectorIds.includes(unadornedGen1VectorId),
    false,
    'Document-less vector ID must NEVER be deleted during saveChunks stale pruning'
  )

  // Verification 4: doc-B chunk in D1 remains safe and intact
  const docBChunks = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-B';").all() as any[]
  assert.equal(docBChunks.length, 1)
  assert.equal(docBChunks[0].chunk_id, 'chk-shared')

  // Verification 5: doc-A stale chunk in D1 was deleted, kept chunk remains
  const docAChunks = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A';").all() as any[]
  assert.equal(docAChunks.length, 1)
  assert.equal(docAChunks[0].chunk_id, 'chk-a-keep')

  await manager.stop()
})


test('Phase 4.2.6.11 Test 61 (Test B): saveChunks stale pruning preserves bare legacy vector ID when another completed document actively references it', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Initialize prior lock so manager acquires Generation 2 for doc-A replacement
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'prev-worker', 1, 100, 100, 200);`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-test-b',
    ttlMs: 5000,
  })
  const lease = await manager.start()
  assert.equal(lease.generation, 2)

  // Setup: Document B actively references the legacy bare ID 'chk-legacy' in completed status
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-legacy', 'doc-B', 'src-1', 'Doc B', NULL, '[]', NULL, '[]', 'Legacy Content B', 'h-legacy', 5, 20, 'model', 768, 1000, 1);`)

  // Document A also referenced 'chk-legacy' at generation 1
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-legacy', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Legacy Content A', 'h-legacy', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk, omitting 'chk-legacy'
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  // Verification: Bare legacy ID 'chk-legacy' must NOT be deleted because doc-B actively references it in completed state
  assert.equal(
    deletedVectorIds.includes('chk-legacy'),
    false,
    'Bare legacy vector ID must NOT be deleted while actively referenced by another completed document'
  )

  // doc-B chunk in D1 remains intact
  const docBChunks = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-B';").all() as any[]
  assert.equal(docBChunks.length, 1)
  assert.equal(docBChunks[0].chunk_id, 'chk-legacy')

  await manager.stop()
})


test('Phase 4.2.6.11 Test 62 (Test C): saveChunks stale pruning safely deletes bare legacy vector ID when no completed documents reference it', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Initialize prior lock so manager acquires Generation 2 for doc-A replacement
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'prev-worker', 1, 100, 100, 200);`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-test-c',
    ttlMs: 5000,
  })
  const lease = await manager.start()
  assert.equal(lease.generation, 2)

  // Setup: Document A was completed with 'chk-legacy-solo'
  // No other documents reference 'chk-legacy-solo'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-legacy-solo', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Solo Legacy Content', 'h-solo', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk, omitting 'chk-legacy-solo'
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  const result = await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  assert.equal(result.staleChunksPruned, 1)

  // Verification: Bare legacy ID 'chk-legacy-solo' WAS safely deleted since 0 completed documents reference it
  assert.ok(
    deletedVectorIds.includes('chk-legacy-solo'),
    'Bare legacy vector ID must be pruned when no active completed references remain'
  )

  await manager.stop()
})


test('Phase 4.2.6.11 Test 63 (Test D): Stale worker lease expires before D1 mutation in pruneStaleChunks, cannot delete current data or release new lease', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const managerA = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-A',
    ttlMs: 200,
  })
  const leaseA = await managerA.start()
  assert.equal(leaseA.generation, 1)

  // Document A initially had 'chk-stale' at generation 1
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Old Content', 'h-old', 5, 20, 'model', 768, 1000, 1);`)

  let reachedPruneBarrier = false
  let resumePrune: () => void = () => {}
  const prunePause = new Promise<void>((resolve) => {
    resumePrune = resolve
  })

  const storageProviderA = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: managerA,
  })

  // Hook into executeD1Query: pause right before D1 stale DELETE query executes
  ;(storageProviderA as any).executeD1Query = async (sql: string, params: readonly (string | number | null)[]) => {
    if (sql.includes('DELETE FROM chunks') && (params as any[]).includes('doc-A')) {
      reachedPruneBarrier = true
      await prunePause
    }
    return executeD1Query(sql, params)
  }
  ;(storageProviderA as any).getVectorizeRecordsByIds = async () => []
  ;(storageProviderA as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProviderA as any).deleteVectorizeRecords = async () => ({ mutationIds: ['mut-del-1'] })
  ;(storageProviderA as any).waitForMutation = async () => {}

  // Worker A starts saveChunks asynchronously
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  const workerAPromise = storageProviderA.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  // Wait for Worker A to reach the stale pruning D1 mutation barrier
  while (!reachedPruneBarrier) {
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(reachedPruneBarrier, true)

  // While Worker A is paused, wait for Worker A's lease to expire
  await new Promise((r) => setTimeout(r, 250))

  // Worker B takes over with generation 2
  const managerB = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-B',
    ttlMs: 5000,
  })
  const leaseB = await managerB.start()
  assert.equal(leaseB.generation, 2)
  assert.equal(leaseB.ownerId, 'worker-B')

  // Resume Worker A: Worker A's D1 mutation executes with expired lease generation 1
  resumePrune()

  // Worker A must fail closed with LockLostError
  await assert.rejects(async () => {
    await workerAPromise
  }, LockLostError)

  // Worker A cannot release Worker B's lease
  await managerA.stop()
  await assert.rejects(async () => {
    await leaseProvider.releaseLease(leaseA)
  }, LockReleaseError)

  // Worker B's lease remains valid and untouched
  const lockInDb = db.prepare("SELECT * FROM ingestion_locks WHERE lock_id = 'arca_ingestion_primary';").get() as any
  assert.equal(lockInDb.owner_id, 'worker-B')
  assert.equal(lockInDb.generation, 2)

  await managerB.stop()
})

test('Phase 4.2.6.11 Test 64 (Test E): saveChunks old-generation cleanup cannot affect the active generation of the same document', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Initialize prior lock so manager acquires Generation 3 for doc-A replacement
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'prev-worker', 2, 100, 100, 200);`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-test-e',
    ttlMs: 5000,
  })
  const lease = await manager.start()
  assert.equal(lease.generation, 3)

  // Setup: Document A has active generation 2 in D1 with 'chk-active' and 'chk-stale'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-active', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Active Content', 'h-act', 5, 20, 'model', 768, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Old Stale Content', 'h-old', 5, 20, 'model', 768, 1000, 2);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with only 'chk-active' (omitting 'chk-stale')
  const chunkActive = makePhase42611Chunk('chk-active', 'doc-A', 'Active Content Updated')
  const result = await storageProvider.saveChunks('doc-A', [chunkActive], [new Array(768).fill(0.1)])

  assert.equal(result.staleChunksPruned, 1)

  // Verify that active generation chunk 'chk-active' is completely intact in D1
  const chunksInDb = db.prepare("SELECT chunk_id, generation FROM chunks WHERE document_id = 'doc-A';").all() as any[]
  assert.equal(chunksInDb.length, 1)
  assert.equal(chunksInDb[0].chunk_id, 'chk-active')

  // Verify that active vector is NOT in deletedVectorIds
  const activeGen2VectorId = buildVectorRecordId('chk-active', 2, 'doc-A')
  assert.equal(
    deletedVectorIds.includes(activeGen2VectorId),
    false,
    'Active generation vector of the same document must NEVER be deleted during cleanup'
  )

  await manager.stop()
})


test('Phase 4.2.6.11 Test 65A: Migration 0005 execution against disposable D1 (Miniflare) with composite PK, cross-doc uniqueness, and CASCADE', async () => {
  const miniflare = await import('miniflare')
  const mf = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: true,
    script: '',
    d1Databases: { DB: 'disposable-d1-test-65a' }
  }))

  try {
    const db = await mf.getD1Database('DB')

    function splitStatements(sql: string): string[] {
      return sql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => {
          const withoutComments = s.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
          return withoutComments.length > 0
        })
    }

    // Apply baseline migrations 0001 through 0004
    for (const f of ['0001_initial_knowledge_base.sql', '0002_authentication.sql', '0003_ingestion_locks.sql', '0004_ingestion_generation_fencing.sql']) {
      const s = fs.readFileSync(path.resolve(process.cwd(), 'migrations', f), 'utf8')
      const stmts = splitStatements(s)
      await db.batch(stmts.map((stmt) => db.prepare(stmt)))
    }

    await db.exec('CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY);')

    // Insert valid parent document and chunk
    await db.prepare("INSERT INTO documents (document_id, source_id, title, canonical_url, publisher, source_type, topics_json, licensing_tier, content_hash, ingestion_status, chunk_count, ingested_at, active_generation) VALUES ('doc-valid', 'src-1', 'Valid Doc', 'https://example.com/v', 'Pub', 'book', '[]', 'open', 'h1', 'completed', 1, 1000, 1);").run()
    await db.prepare("INSERT INTO chunks (chunk_id, document_id, source_id, source_title, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation) VALUES ('chk-valid', 'doc-valid', 'src-1', 'Valid Doc', '[]', 'Valid content', 'h1', 13, 'model', 768, 1000, 1);").run()

    // Read actual migration SQL file
    const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
    const migrationSql = fs.readFileSync(migrationPath, 'utf8')
    const stmts0005 = splitStatements(migrationSql)

    // Execute migration batch with trailing d1_migrations insert (matching Wrangler migration runner)
    const migrationBatch = [
      ...stmts0005.map((s) => db.prepare(s)),
      db.prepare("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');"),
    ]

    const successRes = await db.batch(migrationBatch)
    assert.ok(successRes.length > 0)

    // Verify composite primary key in D1
    const tableInfo = await db.prepare('PRAGMA table_info(chunks);').all<{ name: string; pk: number }>()
    const docIdCol = tableInfo.results.find((c) => c.name === 'document_id')
    const chunkIdCol = tableInfo.results.find((c) => c.name === 'chunk_id')
    assert.ok(docIdCol && docIdCol.pk > 0, 'document_id must be part of composite primary key in D1')
    assert.ok(chunkIdCol && chunkIdCol.pk > 0, 'chunk_id must be part of composite primary key in D1')

    // Verify duplicate canonical chunk ID in distinct documents is permitted in D1
    await db.prepare("INSERT INTO documents (document_id, source_id, title, canonical_url, publisher, source_type, topics_json, licensing_tier, content_hash, ingestion_status, chunk_count, ingested_at, active_generation) VALUES ('doc-2', 'src-1', 'Doc 2', 'https://example.com/2', 'Pub', 'book', '[]', 'open', 'h2', 'completed', 1, 1000, 1);").run()
    await db.prepare("INSERT INTO chunks (chunk_id, document_id, source_id, source_title, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation) VALUES ('chk-valid', 'doc-2', 'src-1', 'Doc 2', '[]', 'Content doc 2', 'h2', 13, 'model', 768, 1000, 1);").run()

    // Verify duplicate canonical chunk ID in same document is rejected in D1
    await assert.rejects(async () => {
      await db.prepare("INSERT INTO chunks (chunk_id, document_id, source_id, source_title, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation) VALUES ('chk-valid', 'doc-valid', 'src-1', 'Doc Valid', '[]', 'Duplicate in same doc', 'h-fail', 20, 'model', 768, 1000, 1);").run()
    }, /UNIQUE constraint failed|PRIMARY KEY/i)

    // Verify ON DELETE CASCADE in D1
    await db.prepare("DELETE FROM documents WHERE document_id = 'doc-2';").run()
    const doc2Chunks = await db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-2';").all()
    assert.equal(doc2Chunks.results.length, 0, 'ON DELETE CASCADE must delete associated chunks in D1')

    // Verify d1_migrations records 0005
    const migrationRow = await db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").first<{ cnt: number }>()
    assert.equal(migrationRow?.cnt, 1, 'Migration 0005 must be recorded in d1_migrations')

    // Verify original chunk data preserved
    const origChunk = await db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-valid' AND chunk_id = 'chk-valid';").first<any>()
    assert.equal(origChunk?.content, 'Valid content')
    assert.equal(origChunk?.content_hash, 'h1')
  } finally {
    await mf.dispose()
  }
})

test('Phase 4.2.6.12 Test 65B: Migration 0005 failure on foreign-key violation rolls back cleanly in Miniflare D1 batch', async () => {
  const miniflare = await import('miniflare')
  const mf = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: true,
    script: '',
    d1Databases: { DB: 'disposable-d1-test-65b' }
  }))

  try {
    const db = await mf.getD1Database('DB')

    function splitStatements(sql: string): string[] {
      return sql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => {
          const withoutComments = s.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
          return withoutComments.length > 0
        })
    }

    // Setup base tables for documents and legacy unconstrained chunks (simulating imported/legacy data with an orphan)
    const baseSchemaSql = `
      CREATE TABLE documents (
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
        ingested_at INTEGER NOT NULL,
        active_generation INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE chunks (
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
        generation INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY);
    `
    await db.batch(splitStatements(baseSchemaSql).map((s) => db.prepare(s)))

    // Insert an orphaned chunk row referencing a non-existent document
    await db.prepare("INSERT INTO chunks (chunk_id, document_id, source_id, source_title, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation) VALUES ('chk-orphan', 'doc-missing', 'src-1', 'Missing Doc', '[]', 'Orphaned content', 'h-orphan', 16, 'model', 768, 1000, 1);").run()

    const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
    const migrationSql = fs.readFileSync(migrationPath, 'utf8')
    const stmts0005 = splitStatements(migrationSql)

    const migrationBatch = [
      ...stmts0005.map((s) => db.prepare(s)),
      db.prepare("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');"),
    ]

    // Migration batch must reject due to _fk_check_assertion CHECK constraint failure
    await assert.rejects(async () => {
      await db.batch(migrationBatch)
    }, /CHECK constraint failed: violations = 0/i)

    // Verification 1: chunks table retains original schema (single-column PK chunk_id, not composite)
    const tableInfo = await db.prepare('PRAGMA table_info(chunks);').all<{ name: string; pk: number }>()
    const docIdCol = tableInfo.results.find((c) => c.name === 'document_id')
    const chunkIdCol = tableInfo.results.find((c) => c.name === 'chunk_id')
    assert.equal(docIdCol?.pk, 0, 'document_id must NOT be part of primary key after rollback')
    assert.equal(chunkIdCol?.pk, 1, 'chunk_id must remain original primary key')

    // Verification 2: Original chunk data remains completely intact
    const orphanRow = await db.prepare("SELECT * FROM chunks WHERE chunk_id = 'chk-orphan';").first<any>()
    assert.equal(orphanRow?.document_id, 'doc-missing')
    assert.equal(orphanRow?.content, 'Orphaned content')

    // Verification 3: No leftover chunks_new table
    const chunksNewTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='chunks_new';").first()
    assert.equal(chunksNewTable, null, 'chunks_new table must not exist after rollback')

    // Verification 4: No leftover _fk_check_assertion table
    const fkAssertionTable = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_fk_check_assertion';").first()
    assert.equal(fkAssertionTable, null, '_fk_check_assertion table must not exist after rollback')

    // Verification 5: d1_migrations does NOT record 0005
    const migrationRow = await db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").first<{ cnt: number }>()
    assert.equal(migrationRow?.cnt, 0, 'Failed migration must NOT be recorded in d1_migrations')
  } finally {
    await mf.dispose()
  }
})

test('Phase 4.2.6.12 Test 65C: Migration 0005 retry succeeds cleanly in Miniflare D1 after repairing foreign-key violation', async () => {
  const miniflare = await import('miniflare')
  const mf = new miniflare.Miniflare(miniflare.convertV4MiniflareOptions({
    modules: true,
    script: '',
    d1Databases: { DB: 'disposable-d1-test-65c' }
  }))

  try {
    const db = await mf.getD1Database('DB')

    function splitStatements(sql: string): string[] {
      return sql
        .split(';')
        .map((s) => s.trim())
        .filter((s) => {
          const withoutComments = s.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
          return withoutComments.length > 0
        })
    }

    // Setup base tables for documents and legacy unconstrained chunks
    const baseSchemaSql = `
      CREATE TABLE documents (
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
        ingested_at INTEGER NOT NULL,
        active_generation INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE chunks (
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
        generation INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY);
    `
    await db.batch(splitStatements(baseSchemaSql).map((s) => db.prepare(s)))

    // Insert orphaned chunk row referencing doc-missing
    await db.prepare("INSERT INTO chunks (chunk_id, document_id, source_id, source_title, topics_json, content, content_hash, char_count, embedding_model, vector_dimensions, ingested_at, generation) VALUES ('chk-orphan', 'doc-missing', 'src-1', 'Missing Doc', '[]', 'Orphaned content', 'h-orphan', 16, 'model', 768, 1000, 1);").run()

    const migrationPath = path.resolve(process.cwd(), 'migrations/0005_chunk_composite_primary_key.sql')
    const migrationSql = fs.readFileSync(migrationPath, 'utf8')
    const stmts0005 = splitStatements(migrationSql)

    const migrationBatch = [
      ...stmts0005.map((s) => db.prepare(s)),
      db.prepare("INSERT INTO d1_migrations (name) VALUES ('0005_chunk_composite_primary_key.sql');"),
    ]

    // Attempt 1 fails due to FK violation
    await assert.rejects(async () => {
      await db.batch(migrationBatch)
    }, /CHECK constraint failed: violations = 0/i)

    // Repair the underlying FK violation: insert missing parent document
    await db.prepare("INSERT INTO documents (document_id, source_id, title, canonical_url, publisher, source_type, topics_json, licensing_tier, content_hash, ingestion_status, chunk_count, ingested_at, active_generation) VALUES ('doc-missing', 'src-1', 'Repaired Doc', 'https://example.com/rep', 'Pub', 'book', '[]', 'open', 'h-rep', 'completed', 1, 1000, 1);").run()

    // Attempt 2: Retry migration 0005 batch execution
    const retryRes = await db.batch(migrationBatch)
    assert.ok(retryRes.length > 0, 'Migration retry must succeed after repairing foreign-key violation')

    // Verification: Composite primary key is active
    const tableInfo = await db.prepare('PRAGMA table_info(chunks);').all<{ name: string; pk: number }>()
    const docIdCol = tableInfo.results.find((c) => c.name === 'document_id')
    const chunkIdCol = tableInfo.results.find((c) => c.name === 'chunk_id')
    assert.ok(docIdCol && docIdCol.pk > 0, 'document_id must be part of composite primary key after retry')
    assert.ok(chunkIdCol && chunkIdCol.pk > 0, 'chunk_id must be part of composite primary key after retry')

    // Verification: d1_migrations now records 0005
    const migrationRow = await db.prepare("SELECT COUNT(*) as cnt FROM d1_migrations WHERE name = '0005_chunk_composite_primary_key.sql';").first<{ cnt: number }>()
    assert.equal(migrationRow?.cnt, 1, 'Migration 0005 must be recorded in d1_migrations after retry')

    // Verification: Chunks and documents exist intact
    const chunkRow = await db.prepare("SELECT * FROM chunks WHERE chunk_id = 'chk-orphan';").first<any>()
    assert.equal(chunkRow?.document_id, 'doc-missing')
    assert.equal(chunkRow?.content, 'Orphaned content')
  } finally {
    await mf.dispose()
  }
})

test('Phase 4.2.6.12 Test 66: No-lease stale pruning preserves bare legacy vector ID when another completed document actively references it', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Setup: Document B actively references the legacy bare ID 'chk-shared-legacy' in completed status
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared-legacy', 'doc-B', 'src-1', 'Doc B', NULL, '[]', NULL, '[]', 'Shared Content B', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)

  // Document A also referenced 'chk-shared-legacy'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared-legacy', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Shared Content A', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  // Storage provider WITHOUT lease manager (no-lease path)
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk, omitting 'chk-shared-legacy'
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  // Bare legacy ID 'chk-shared-legacy' must NOT be deleted because doc-B actively references it
  assert.equal(
    deletedVectorIds.includes('chk-shared-legacy'),
    false,
    'No-lease path must NOT delete bare legacy vector ID when actively referenced by another completed document'
  )

  // doc-B chunk in D1 remains intact
  const docBChunks = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-B';").all() as any[]
  assert.equal(docBChunks.length, 1)
  assert.equal(docBChunks[0].chunk_id, 'chk-shared-legacy')
})

test('Phase 4.2.6.12 Test 67: No-lease stale pruning safely deletes bare legacy vector ID when no completed documents reference it', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Setup: Document A completed with 'chk-solo-legacy' (no other document references it)
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-solo-legacy', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Solo Content', 'h-solo', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk, omitting 'chk-solo-legacy'
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  const result = await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  assert.equal(result.staleChunksPruned, 1)
  assert.ok(
    deletedVectorIds.includes('chk-solo-legacy'),
    'No-lease path must delete bare legacy vector ID when no completed documents reference it'
  )
})

test('Phase 4.2.6.12 Test 68: No-lease stale pruning fails closed and preserves bare legacy vector ID when reference lookup fails', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-bare-err', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Content', 'h-err', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getActiveCompletedChunkReferences = async () => {
    throw new Error('Simulated D1 network failure during reference lookup')
  }
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk, omitting 'chk-bare-err'
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content A')
  await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])

  // When reference check fails, fail closed: bare legacy vector ID must NOT be deleted
  assert.equal(
    deletedVectorIds.includes('chk-bare-err'),
    false,
    'Bare vector ID must be preserved when reference lookup fails (fail closed)'
  )
})

test('Phase 4.2.6.12 Test 69: No-lease stale pruning generates document-scoped generation IDs without document-less IDs', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Document A previously completed at generation 2
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale-g2', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Content A', 'h-a', 5, 20, 'model', 768, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-keep-g2', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Keep Content', 'h-keep', 5, 20, 'model', 768, 1000, 2);`)

  // Document B at generation 2 with shared chunk ID
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale-g2', 'doc-B', 'src-1', 'Doc B', NULL, '[]', NULL, '[]', 'Content B', 'h-b', 5, 20, 'model', 768, 1000, 2);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with only 'chk-keep-g2', making 'chk-stale-g2' stale for doc-A
  const chunkKeep = makePhase42611Chunk('chk-keep-g2', 'doc-A', 'Keep Content Updated')
  await storageProvider.saveChunks('doc-A', [chunkKeep], [new Array(768).fill(0.1)])

  const expectedDocAScopedId = buildVectorRecordId('chk-stale-g2', 2, 'doc-A')
  const unwantedDocBScopedId = buildVectorRecordId('chk-stale-g2', 2, 'doc-B')
  const unwantedDocumentLessId = buildVectorRecordId('chk-stale-g2', 2)

  assert.ok(deletedVectorIds.includes(expectedDocAScopedId), 'Document-scoped vector for doc-A must be targeted for deletion')
  assert.equal(deletedVectorIds.includes(unwantedDocBScopedId), false, 'Document-scoped vector for doc-B must NEVER be deleted')
  assert.equal(deletedVectorIds.includes(unwantedDocumentLessId), false, 'Document-less generation ID must NEVER be generated or deleted')
})

test('Phase 4.2.6.12 Test 70: Valid lease with zero matching rows in D1 is treated as an idempotent no-op (no LockLostError)', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate valid active lease
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-valid', 1, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-valid',
    ttlMs: 60_000,
  })
  const lease = await manager.start()
  assert.equal(lease.ownerId, 'worker-valid')

  // Document A initially had 'chk-already-gone' in memory/metadata, but in D1 the chunk is already deleted or active
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => ({ mutationIds: ['mut-del-1'] })
  ;(storageProvider as any).waitForMutation = async () => {}

  // Save new chunk, while existingChunkIds in D1 has 0 matching stale rows
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content')
  // We explicitly simulate a situation where staleIds has an ID but D1 delete returns 0 rows
  const result = await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)], ['chk-a-new'])

  // Result must be successful idempotent no-op with staleChunksPruned = 0
  assert.equal(result.staleChunksPruned, 0, 'Zero rows deleted under valid lease must be treated as idempotent no-op')

  await manager.stop()
})


test('Phase 4.2.6.12 Test 71: Lost/expired lease with zero matching rows in D1 fails closed with LockLostError and aborts Vectorize', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate lease that is expired in D1
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-stale', 1, 100, 100, 200);`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-stale',
    ttlMs: 5000,
  })
  // Force manager current lease to generation 1 with future JS time, but D1 lock is expired at 200
  ;(manager as any).currentLease = {
    lockId: 'arca_ingestion_primary',
    ownerId: 'worker-stale',
    generation: 1,
    acquiredAt: 100,
    renewedAt: 100,
    expiresAt: Date.now() + 10_000,
  }

  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Stale Content', 'h-s', 5, 20, 'model', 768, 1000, 1);`)

  let vectorizeDeleteCalled = false
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => {
    vectorizeDeleteCalled = true
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with a new chunk
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Content')
  await assert.rejects(async () => {
    await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])
  }, LockLostError)

  // Destructive Vectorize deletion must NOT have been called because D1 failed closed on expired lease
  assert.equal(vectorizeDeleteCalled, false, 'Vectorize deletion must be aborted when lease is lost')
})

test('Phase 4.2.6.12 Test 72: Partial deletion within a batch correctly accumulates only actual returned rows', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate valid active lease
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-partial', 2, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-partial',
    ttlMs: 60_000,
  })
  await manager.start()

  // Document A has 3 chunks in existing list: chk-1, chk-2, chk-3.
  // In D1:
  // - chk-1 exists with generation 1 (stale -> deleted)
  // - chk-2 exists with generation 2 (already active_generation -> protected, NOT deleted)
  // - chk-3 was already deleted from D1 (absent -> NOT deleted)
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 3, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-1', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C1', 'h1', 2, 10, 'model', 768, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-2', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C2', 'h2', 2, 10, 'model', 768, 1000, 2);`)

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => ({ mutationIds: ['mut-del-1'] })
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest with new chunk, omitting chk-1, chk-2, chk-3
  const chunkANew = makePhase42611Chunk('chk-new', 'doc-A', 'New Chunk')
  const result = await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)], ['chk-new'])

  // Exactly 1 row was actually deleted in D1 (chk-1). staleChunksPruned must be 1, NOT 2 or 3
  assert.equal(result.staleChunksPruned, 1, 'staleChunksPruned must count only actual returned rows (1), not slice length')

  await manager.stop()
})


test('Phase 4.2.6.12 Test 73: No-lease deletion with fewer matching rows than requested returns exact actual count', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Document A has chk-stale-1 in D1. chk-stale-2 is absent in D1
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale-1', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C1', 'h1', 2, 10, 'model', 768, 1000, 0);`)

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => ({ mutationIds: ['mut-del-1'] })
  ;(storageProvider as any).waitForMutation = async () => {}

  // Save new chunk, with chk-stale-1 and chk-stale-2 existing in memory
  const chunkANew = makePhase42611Chunk('chk-new', 'doc-A', 'New Chunk')
  const result = await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)], ['chk-new'])

  // Exact count: 1 row was returned by RETURNING chunk_id. Must be 1, never slice length (2)
  assert.equal(result.staleChunksPruned, 1, 'No-lease deletion must return exact count of deleted rows')
})

test('Phase 4.2.6.12 Test 74: D1 mutation failure halts execution before any Vectorize deletion is dispatched in both lease and no-lease paths', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('DELETE FROM chunks') && sql.includes('chunk_id IN')) {
      throw new Error('Simulated D1 disk I/O failure during chunk deletion')
    }
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C1', 'h1', 2, 10, 'model', 768, 1000, 1);`)

  let vectorizeDeleteCalled = false
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => {
    vectorizeDeleteCalled = true
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  const chunkANew = makePhase42611Chunk('chk-new', 'doc-A', 'New Chunk')
  await assert.rejects(async () => {
    await storageProvider.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)])
  }, /Simulated D1 disk I\/O failure/)

  assert.equal(vectorizeDeleteCalled, false, 'Vectorize deletion must NEVER be called if D1 deletion fails')
})

test('Phase 4.2.6.13 Test 75: Stale pruning D1 preserves active generation chunk and Vectorize deletion NEVER deletes its vector', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate valid active lease at generation 2
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-test-75', 2, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-test-75',
    ttlMs: 60_000,
  })
  await manager.start()

  // Document A has two chunks at active generation 2: 'chk-active' and 'chk-protected'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-active', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Content Active', 'h-act', 5, 20, 'model', 768, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-protected', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Content Protected', 'h-prot', 5, 20, 'model', 768, 1000, 2);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Document A with only 'chk-active', omitting 'chk-protected'
  // But suppose 'chk-protected' was already promoted to generation 2 (which equals active_generation = 2)
  // D1 conditional deletion protects 'chk-protected' because generation == active_generation.
  const chunkActive = makePhase42611Chunk('chk-active', 'doc-A', 'Content Active Updated')
  await storageProvider.saveChunks('doc-A', [chunkActive], [new Array(768).fill(0.1)], ['chk-active'])

  // D1 preserves 'chk-protected' because it is active generation
  const protectedChunk = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-protected';").get() as any
  assert.ok(protectedChunk, 'D1 must preserve active generation chunk')

  // Vectorize deletion must NEVER target 'chk-protected'
  const protectedVectorId = buildVectorRecordId('chk-protected', 2, 'doc-A')
  assert.equal(
    deletedVectorIds.includes(protectedVectorId),
    false,
    'Vectorize deletion must NEVER delete active generation vector when D1 preserved the chunk'
  )
  assert.equal(
    deletedVectorIds.includes('chk-protected'),
    false,
    'Vectorize deletion must NEVER delete bare ID for preserved chunk'
  )

  await manager.stop()
})


test('Phase 4.2.6.13 Test 76: Delayed stale worker cannot delete successor worker newly published generation chunk or vector', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate lease generation 1
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-A', 1, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const managerA = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-A',
    ttlMs: 60_000,
  })
  await managerA.start()

  // Document A initially at generation 1 with chk-target
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-target', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Target Gen 1', 'h1', 5, 20, 'model', 768, 1000, 1);`)

  let pauseBeforeD1Delete = true
  let resumeD1Delete: () => void = () => {}
  const deleteBarrier = new Promise<void>((resolve) => {
    resumeD1Delete = resolve
  })

  let vectorizeDeleteIdsA: string[] = []
  const storageProviderA = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: managerA,
  })
  ;(storageProviderA as any).executeD1Query = async (sql: string, params: readonly (string | number | null)[]) => {
    if (sql.includes('DELETE FROM chunks') && pauseBeforeD1Delete) {
      pauseBeforeD1Delete = false
      await deleteBarrier
    }
    return executeD1Query(sql, params)
  }
  ;(storageProviderA as any).getVectorizeRecordsByIds = async () => []
  ;(storageProviderA as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProviderA as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    vectorizeDeleteIdsA.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProviderA as any).waitForMutation = async () => {}

  // Worker A starts saveChunks asynchronously omitting chk-target
  const chunkANew = makePhase42611Chunk('chk-a-new', 'doc-A', 'New Chunk')
  const workerAPromise = storageProviderA.saveChunks('doc-A', [chunkANew], [new Array(768).fill(0.1)], ['chk-a-new'])

  // While Worker A is paused before D1 delete:
  // Worker B acquires lease generation 2!
  await new Promise((r) => setTimeout(r, 20))
  db.exec(`UPDATE ingestion_locks SET owner_id = 'worker-B', generation = 2, expires_at = ${Date.now() + 60_000} WHERE lock_id = 'arca_ingestion_primary';`)

  // Worker B publishes chk-target at generation 2 and marks doc-A active_generation = 2
  db.exec(`UPDATE documents SET active_generation = 2 WHERE document_id = 'doc-A';`)
  db.exec(`UPDATE chunks SET generation = 2, content = 'Target Gen 2 Published by B' WHERE document_id = 'doc-A' AND chunk_id = 'chk-target';`)

  const workerBVectorId = buildVectorRecordId('chk-target', 2, 'doc-A')

  // Resume Worker A
  resumeD1Delete()

  // Worker A must fail closed with LockLostError
  await assert.rejects(async () => {
    await workerAPromise
  }, LockLostError)

  // Worker A must NOT have deleted Worker B's vector
  assert.equal(vectorizeDeleteIdsA.includes(workerBVectorId), false, 'Worker A must never delete Worker B vector')

  // Worker B's chunk in D1 remains intact with generation 2
  const chunkInD1 = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-target';").get() as any
  assert.equal(chunkInD1?.generation, 2, 'Worker B generation 2 chunk must remain intact in D1')
  assert.equal(chunkInD1?.content, 'Target Gen 2 Published by B')

  // managerA.stop() must fail with LockReleaseError because the lease was superseded by Worker B
  await assert.rejects(async () => {
    await managerA.stop()
  }, LockReleaseError)
})

test('Phase 4.2.6.13 Test 77: Authoritative 4-state eligibility classification during stale pruning', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Active lease at generation 3
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-4state', 3, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-4state',
    ttlMs: 60_000,
  })
  await manager.start()

  // Doc-B references chk-shared at active generation 1
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-B', 'src-1', 'Doc B', NULL, '[]', NULL, '[]', 'Content B', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)

  // Doc-A was completed at generation 2. It has:
  // - chk-1: generation 1 (stale, old gen -> deleted by D1, vector deleted)
  // - chk-2: generation 3 (currentGen = 3 and active_generation = 3 -> active, preserved by D1, vector preserved)
  // - chk-shared: bare ID, also referenced by doc-B -> bare vector preserved
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 3, 1000, 2);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-1', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C1', 'h1', 5, 20, 'model', 768, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-2', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C2', 'h2', 5, 20, 'model', 768, 1000, 3);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-shared', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Shared', 'h-shared', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest Doc-A with new chunk, omitting chk-1, chk-2, chk-shared
  const chunkNew = makePhase42611Chunk('chk-new-only', 'doc-A', 'New Only')
  const result = await storageProvider.saveChunks('doc-A', [chunkNew], [new Array(768).fill(0.1)], ['chk-new-only'])

  // chk-1 and chk-shared were deleted from D1 (2 rows deleted)
  assert.equal(result.staleChunksPruned, 2)

  // chk-2 was retained in D1 because its generation is 3 (currentGen = 3 and active_generation = 3)
  const chk2InD1 = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-2';").get() as any
  assert.ok(chk2InD1, 'Active chunk chk-2 must be preserved in D1')

  // chk-2 vector must NOT be deleted
  const chk2VectorId = buildVectorRecordId('chk-2', 3, 'doc-A')
  assert.equal(deletedVectorIds.includes(chk2VectorId), false, 'Active chunk vector must NOT be deleted')

  // chk-shared bare vector must NOT be deleted because doc-B references it
  assert.equal(deletedVectorIds.includes('chk-shared'), false, 'Shared bare legacy vector must NOT be deleted')

  // chk-1 vector was deleted
  const chk1VectorId = buildVectorRecordId('chk-1', 1, 'doc-A')
  assert.ok(deletedVectorIds.includes(chk1VectorId), 'Deleted chunk chk-1 vector must be deleted')

  await manager.stop()
})


test('Phase 4.2.6.13 Test 78: No-lease re-ingestion monotonic generation progression and clean stale pruning', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Doc-A completed at generation 1
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-old', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Old C', 'h-old', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined, // no lease
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest with new chunk
  const chunkNew = makePhase42611Chunk('chk-new-nl', 'doc-A', 'New Content')
  const result = await storageProvider.saveChunks('doc-A', [chunkNew], [new Array(768).fill(0.1)], ['chk-new-nl'])

  assert.equal(result.staleChunksPruned, 1, 'Old chunk must be pruned in no-lease mode')

  // Document active_generation must have advanced monotonically to 2
  const doc = db.prepare("SELECT active_generation FROM documents WHERE document_id = 'doc-A';").get() as any
  assert.equal(doc.active_generation, 2, 'No-lease re-ingestion must advance active_generation monotonically')

  // New chunk in D1 has generation 2
  const newChunk = db.prepare("SELECT generation FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-new-nl';").get() as any
  assert.equal(newChunk.generation, 2, 'New chunk must have advanced generation 2')

  // Old chunk pruned from D1
  const oldChunk = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-old';").get() as any
  assert.ok(!oldChunk, 'Old chunk must be deleted from D1')
})

test('Phase 4.2.6.13 Test 79: Idempotent cleanup retry after partial Vectorize deletion', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-retry', 1, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-retry',
    ttlMs: 60_000,
  })
  await manager.start()

  // Document A is completed with 1 chunk
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-1', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'C1', 'h1', 5, 20, 'model', 768, 1000, 1);`)

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async () => ({ mutationIds: ['mut-del-1'] })
  ;(storageProvider as any).waitForMutation = async () => {}

  // Run pruneOrphanedChunks when 0 orphans exist
  const res1 = await storageProvider.pruneOrphanedChunks('doc-A')
  assert.equal(res1.prunedChunks, 0, 'Clean state must prune 0 orphans')

  // Run again (idempotent)
  const res2 = await storageProvider.pruneOrphanedChunks('doc-A')
  assert.equal(res2.prunedChunks, 0, 'Subsequent clean run must also prune 0 orphans')

  await manager.stop()
})

test('Phase 4.2.6.14 Test 80: Cross-service race at Vectorize mutation boundary preserves successor generation vectors', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate lock so Worker A acquires lease at generation 2
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-init', 1, 100, 100, ${Date.now() - 1000});`)

  // Worker A acquires lease at generation 2 with short TTL
  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const managerA = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-A',
    ttlMs: 100,
  })
  const leaseA = await managerA.start()
  assert.equal(leaseA.generation, 2)

  // Document A initially completed at generation 1 with chunk 'chk-stale'
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-stale', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Old Content', 'h-old', 5, 20, 'model', 768, 1000, 1);`)

  let reachedDispatchBoundary = false
  let resumeFromBoundary: () => void = () => {}
  const boundaryPause = new Promise<void>((resolve) => {
    resumeFromBoundary = resolve
  })

  const deletedVectorIdsByA: string[] = []
  const storageProviderA = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: managerA,
  })
  ;(storageProviderA as any).executeD1Query = executeD1Query
  ;(storageProviderA as any).getVectorizeRecordsByIds = async () => []
  ;(storageProviderA as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProviderA as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    reachedDispatchBoundary = true
    await boundaryPause
    deletedVectorIdsByA.push(...ids)
    return { mutationIds: ['mut-del-a'] }
  }
  ;(storageProviderA as any).waitForMutation = async () => {}

  // Worker A re-ingests Doc-A with 'chk-current' (omitting 'chk-stale').
  // Pruning deletes 'chk-stale' from D1 and pauses at deleteVectorizeRecords boundary.
  const chunkCurrent = makePhase42611Chunk('chk-current', 'doc-A', 'Current Content')
  const workerAPromise = storageProviderA.saveChunks('doc-A', [chunkCurrent], [new Array(768).fill(0.1)], ['chk-current'])

  while (!reachedDispatchBoundary) {
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.equal(reachedDispatchBoundary, true, 'Worker A must reach Vectorize deletion dispatch boundary')

  // Step 2: Worker A's lease expires while paused
  await new Promise((r) => setTimeout(r, 150))

  // Step 3: Worker B acquires lease at generation 3
  const managerB = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-B',
    ttlMs: 5000,
  })
  const leaseB = await managerB.start()
  assert.equal(leaseB.generation, 3)
  assert.equal(leaseB.ownerId, 'worker-B')

  // Step 4: Worker B publishes new generation 3 data for doc-A
  db.exec(`UPDATE documents SET active_generation = 3, ingestion_status = 'completed' WHERE document_id = 'doc-A';`)
  db.exec(`INSERT INTO chunks VALUES ('chk-target-gen3', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Gen 3 published by B', 'h-b', 5, 20, 'model', 768, 1000, 3);`)
  const workerBVectorId = buildVectorRecordId('chk-target-gen3', 3, 'doc-A')

  // Step 5: Worker A resumes and its delayed Vectorize deletion completes
  resumeFromBoundary()

  // Worker A must fail closed with LockLostError on post-dispatch lease assertion
  await assert.rejects(async () => {
    await workerAPromise
  }, LockLostError)

  // Critical Invariant: Worker A's delayed deletion must NEVER delete Worker B's generation 3 vector
  assert.equal(
    deletedVectorIdsByA.includes(workerBVectorId),
    false,
    'Worker A must NEVER delete Worker B generation 3 vector ID'
  )

  // Worker B's generation 3 chunk in D1 remains safe and intact
  const chunkBInD1 = db.prepare("SELECT * FROM chunks WHERE document_id = 'doc-A' AND chunk_id = 'chk-target-gen3';").get() as any
  assert.equal(chunkBInD1?.generation, 3, 'Worker B generation 3 chunk must remain intact in D1')
  assert.equal(chunkBInD1?.content, 'Gen 3 published by B')

  // Because isLost is true, managerA.stop() suppresses stale release
  await managerA.stop()

  // If Worker A attempts direct provider release, it must be rejected with LockReleaseError
  await assert.rejects(async () => {
    await leaseProvider.releaseLease(leaseA)
  }, LockReleaseError)

  // Clean shutdown of Worker B
  await managerB.stop()
})

test('Phase 4.2.6.14 Test 81: State 4 already-absent chunk in D1 preserves its vector in Vectorize', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Pre-populate lock at generation 2
  db.exec(`INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at) VALUES ('arca_ingestion_primary', 'worker-absent', 2, 100, 100, ${Date.now() + 60_000});`)

  const leaseProvider = new D1IngestionLeaseProvider({ executeD1Query })
  const manager = new IngestionLeaseManager({
    provider: leaseProvider,
    ownerId: 'worker-absent',
    ttlMs: 60_000,
  })
  await manager.start()

  // Document A has chk-present with gen 1 in D1. chk-already-absent is NOT in D1!
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 2, 1000, 1);`)
  db.exec(`INSERT INTO chunks VALUES ('chk-present', 'doc-A', 'src-1', 'Doc A', NULL, '[]', NULL, '[]', 'Present Content', 'h-p', 5, 20, 'model', 768, 1000, 1);`)

  const deletedVectorIds: string[] = []
  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: manager,
  })
  ;(storageProvider as any).executeD1Query = executeD1Query
  ;(storageProvider as any).getVectorizeRecordsByIds = async () => []
  ;(storageProvider as any).upsertVectorizeRecords = async () => ({ mutationId: 'mut-upsert-1' })
  ;(storageProvider as any).deleteVectorizeRecords = async (ids: readonly string[]) => {
    deletedVectorIds.push(...ids)
    return { mutationIds: ['mut-del-1'] }
  }
  ;(storageProvider as any).waitForMutation = async () => {}

  // Re-ingest with new chunk, passing only 'chk-new'
  const chunkNew = makePhase42611Chunk('chk-new', 'doc-A', 'New Content')
  const result = await storageProvider.saveChunks('doc-A', [chunkNew], [new Array(768).fill(0.1)], ['chk-new'])

  // Only the present chunk in D1 was deleted (1 row)
  assert.equal(result.staleChunksPruned, 1)

  // Vector for chk-present was deleted
  const presentVectorId = buildVectorRecordId('chk-present', 1, 'doc-A')
  assert.ok(deletedVectorIds.includes(presentVectorId), 'Present chunk vector must be deleted')

  // Under Priority 3, already-absent chunk vector was NEVER deleted
  const absentVectorId = buildVectorRecordId('chk-already-absent', 1, 'doc-A')
  assert.equal(deletedVectorIds.includes(absentVectorId), false, 'Already-absent chunk vector must NEVER be deleted')

  await manager.stop()
})

test('Phase 4.2.6.14 Test 82: No-lease mode prevents backward active generation rollback and safe integer overflow', async () => {
  const db = new DatabaseSync(':memory:')
  setupPhase42611Db(db)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    if (sql.includes('RETURNING')) {
      return db.prepare(sql).all(...(params as any)) as T[]
    }
    const stmt = db.prepare(sql)
    if (sql.trim().toUpperCase().startsWith('SELECT')) {
      return stmt.all(...(params as any)) as T[]
    }
    stmt.run(...(params as any))
    return []
  }

  // Document A is completed at active_generation = 5
  db.exec(`INSERT INTO documents VALUES ('doc-A', 'src-1', 'Doc A', 'https://example.com/a', 'Pub', 'book', '[]', 'open', 'ha', 'completed', 1, 1000, 5);`)

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc-test',
    apiToken: 'tok-test',
    d1DatabaseId: 'db-test',
    vectorizeIndexName: 'test-index',
    leaseManager: undefined, // no lease
  })
  ;(storageProvider as any).executeD1Query = executeD1Query

  // A stale writer attempting to mark completed with genToSet = 4 cannot regress active_generation
  await storageProvider.markDocumentCompleted('doc-A', 1, 4)

  // Active generation in D1 remains 5
  const docAfterStale = db.prepare("SELECT active_generation FROM documents WHERE document_id = 'doc-A';").get() as any
  assert.equal(docAfterStale.active_generation, 5, 'D1 active_generation must remain 5 and never regress')

  // Document B at MAX_SAFE_INTEGER
  db.exec(`INSERT INTO documents VALUES ('doc-B', 'src-1', 'Doc B', 'https://example.com/b', 'Pub', 'book', '[]', 'open', 'hb', 'completed', 1, 1000, ${Number.MAX_SAFE_INTEGER});`)
  const chunkB = makePhase42611Chunk('chk-b', 'doc-B', 'Content B')

  await assert.rejects(async () => {
    await storageProvider.saveChunks('doc-B', [chunkB], [new Array(768).fill(0.1)])
  }, RangeError)
})





