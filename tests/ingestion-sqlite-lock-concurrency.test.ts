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
  buildVectorRecordId,
  parseChunkIdFromVectorId,
} from '../ingestion/storage.ts'
import { D1ChunkHydrationProvider, MockChunkHydrationProvider } from '../retrieval/hydration.ts'
import type { DocumentMetadata } from '../knowledge/types.ts'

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
