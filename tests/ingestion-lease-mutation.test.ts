/**
 * Arca Phase 4.2.5 — Mutation Completion Proof & Ingestion Exclusivity Regression Tests
 *
 * Validates:
 * 1. Exact mutation ID confirms completion.
 * 2. A different mutation ID with a later timestamp does not confirm completion.
 * 3. Client clock skew cannot cause premature completion.
 * 4. Missing, empty, and malformed mutation IDs fail closed.
 * 5. Mutation timeout reports the last observed watermark.
 * 6. Two concurrent lease acquisitions: exactly one succeeds.
 * 7. Active lease blocks another process.
 * 8. Expired lease can be acquired safely.
 * 9. Old owner cannot renew or release a replacement owner's lease.
 * 10. Heartbeat maintains ownership during a long-running stage.
 * 11. Lost lease prevents subsequent Vectorize writes and D1 commits.
 * 12. Compensation and stale pruning respect lease ownership.
 * 13. Crash/restart reconciliation repairs partially persisted cross-store state.
 */

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  D1IngestionLeaseProvider,
  IngestionLeaseManager,
  LockAcquisitionError,
  LockLostError,
  LockReleaseError,
  LockRenewalError,
  MemoryIngestionLeaseProvider,
} from '../ingestion/lease.ts'
import { CloudflareStorageProvider } from '../ingestion/storage.ts'
import type { IngestionChunk } from '../ingestion/types.ts'

test('Phase 4.2.5 Reg 1: Exact mutation ID confirms completion', async () => {
  const originalFetch = globalThis.fetch
  let pollCount = 0
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info')) {
        pollCount++
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              processedUpToMutation: pollCount >= 2 ? 'mut-target-exact' : 'mut-older-000',
              processedUpToDatetime: new Date().toISOString(),
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'db',
      vectorizeIndexName: 'idx',
      mutationPollIntervalMs: 5,
      mutationMaxWaitMs: 200,
    })

    await provider.waitForMutation('mut-target-exact')
    assert.ok(pollCount >= 2, `Expected at least 2 polls, got ${pollCount}`)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.5 Reg 2: A different mutation ID with a later timestamp does not confirm completion', async () => {
  const originalFetch = globalThis.fetch
  let polls = 0
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info')) {
        polls++
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              // Another writer's mutation with a future timestamp!
              processedUpToMutation: 'mut-other-writer',
              processedUpToDatetime: new Date(Date.now() + 100_000).toISOString(),
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'db',
      vectorizeIndexName: 'idx',
      mutationPollIntervalMs: 10,
      mutationMaxWaitMs: 60,
    })

    // Must NOT return on timestamp match; must fail closed when target mutationId is not matched!
    await assert.rejects(async () => {
      await provider.waitForMutation('mut-my-target')
    }, /Vectorize mutation 'mut-my-target' completion deadline exceeded/i)

    assert.ok(polls >= 2, 'Must have polled multiple times until deadline without false-positive completion')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.5 Reg 3: Client clock skew cannot cause premature completion', async () => {
  const originalFetch = globalThis.fetch
  let polls = 0
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info')) {
        polls++
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              // Cloudflare server clock is 1 hour ahead, but mutation ID is not ours
              processedUpToMutation: 'mut-skewed-clock-other',
              processedUpToDatetime: new Date(Date.now() + 3600_000).toISOString(),
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'db',
      vectorizeIndexName: 'idx',
      mutationPollIntervalMs: 10,
      mutationMaxWaitMs: 50,
    })

    await assert.rejects(async () => {
      await provider.waitForMutation('mut-target-waiting')
    }, /Vectorize mutation 'mut-target-waiting' completion deadline exceeded/i)
    assert.ok(polls >= 1, 'Must have polled at least once')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.5 Reg 4: Missing, empty, and malformed mutation IDs fail closed', async () => {
  const provider = new CloudflareStorageProvider({
    accountId: 'acc',
    apiToken: 'tok',
    d1DatabaseId: 'db',
    vectorizeIndexName: 'idx',
  })

  // Empty string
  await assert.rejects(async () => {
    await provider.waitForMutation('')
  }, /Vectorize mutation ID is missing, empty, or malformed/i)

  // Whitespace only
  await assert.rejects(async () => {
    await provider.waitForMutation('   ')
  }, /Vectorize mutation ID is missing, empty, or malformed/i)

  // Undefined / non-string
  await assert.rejects(async () => {
    await provider.waitForMutation(undefined as unknown as string)
  }, /Vectorize mutation ID is missing, empty, or malformed/i)
})

test('Phase 4.2.5 Reg 5: Mutation timeout reports the last observed watermark', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              processedUpToMutation: 'mut-last-seen-uuid',
              processedUpToDatetime: '2026-11-14T01:23:45.678Z',
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'db',
      vectorizeIndexName: 'idx',
      mutationPollIntervalMs: 10,
      mutationMaxWaitMs: 40,
    })

    let caughtError: Error | undefined
    try {
      await provider.waitForMutation('mut-missing-target')
    } catch (err) {
      caughtError = err as Error
    }

    assert.ok(caughtError, 'Expected deadline exceeded error to be thrown')
    assert.match(caughtError.message, /mut-missing-target/)
    assert.match(caughtError.message, /mut-last-seen-uuid/)
    assert.match(caughtError.message, /2026-11-14T01:23:45\.678Z/)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.5 Reg 6: Two concurrent lease acquisitions: exactly one succeeds', async () => {
  // Use real SQLite D1 schema in memory to test atomic UPSERT behavior
  const db = new DatabaseSync(':memory:')
  db.exec(`
    CREATE TABLE ingestion_locks (
      lock_id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      acquired_at INTEGER NOT NULL,
      renewed_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `)

  const executeD1Query = async <T = unknown>(sql: string, params: readonly (string | number | null)[]): Promise<readonly T[]> => {
    const trimmed = sql.trim().toUpperCase()
    const isSelectOrReturning = trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')
    if (isSelectOrReturning) {
      const stmt = db.prepare(sql)
      return stmt.all(...params) as unknown as readonly T[]
    }
    const stmt = db.prepare(sql)
    stmt.run(...params)
    return []
  }

  const providerA = new D1IngestionLeaseProvider({ executeD1Query })
  const providerB = new D1IngestionLeaseProvider({ executeD1Query })

  // Concurrently attempt acquisition
  const results = await Promise.allSettled([
    providerA.acquireLease({ ownerId: 'proc-A', ttlMs: 10_000 }),
    providerB.acquireLease({ ownerId: 'proc-B', ttlMs: 10_000 }),
  ])

  const fulfilled = results.filter((r) => r.status === 'fulfilled')
  const rejected = results.filter((r) => r.status === 'rejected')

  assert.equal(fulfilled.length, 1, 'Exactly one process must acquire the lease')
  assert.equal(rejected.length, 1, 'The competing process must be rejected')

  const rejectionReason = (rejected[0] as PromiseRejectedResult).reason
  assert.ok(rejectionReason instanceof LockAcquisitionError)
  assert.match(rejectionReason.message, /currently held by active owner/i)
})

test('Phase 4.2.5 Reg 7: Active lease blocks another process', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  const leaseA = await provider.acquireLease({ ownerId: 'owner-alpha', ttlMs: 50_000 })
  assert.equal(leaseA.ownerId, 'owner-alpha')

  // Another process attempts acquisition while leaseA is active
  await assert.rejects(async () => {
    await provider.acquireLease({ ownerId: 'owner-beta', ttlMs: 50_000 })
  }, LockAcquisitionError)
})

test('Phase 4.2.5 Reg 8: Expired lease can be acquired safely', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  // Acquire lease with 10ms TTL
  const leaseA = await provider.acquireLease({ ownerId: 'owner-dead', ttlMs: 10 })
  assert.equal(leaseA.generation, 1)

  // Wait for expiry
  await new Promise((r) => setTimeout(r, 25))

  // New process acquires expired lease
  const leaseB = await provider.acquireLease({ ownerId: 'owner-alive', ttlMs: 50_000 })
  assert.equal(leaseB.ownerId, 'owner-alive')
  assert.equal(leaseB.generation, 2, 'Generation must increment upon taking over expired lease')
})

test('Phase 4.2.5 Reg 9: Old owner cannot renew or release a replacement owner lease', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  const leaseOld = await provider.acquireLease({ ownerId: 'owner-old', ttlMs: 10 })

  // Expire and acquire by replacement owner
  await new Promise((r) => setTimeout(r, 20))
  const leaseNew = await provider.acquireLease({ ownerId: 'owner-new', ttlMs: 50_000 })
  assert.equal(leaseNew.generation, 2)

  // Old owner attempts renewal
  await assert.rejects(async () => {
    await provider.renewLease(leaseOld)
  }, LockRenewalError)

  // Old owner attempts release - must be rejected with LockReleaseError
  await assert.rejects(async () => {
    await provider.releaseLease(leaseOld)
  }, LockReleaseError)

  // Verify replacement lease is still alive and owned by owner-new!
  const current = await provider.getLease()
  assert.equal(current?.ownerId, 'owner-new')
  assert.equal(current?.generation, 2)
})

test('Phase 4.2.5 Reg 10: Heartbeat maintains ownership during a long-running stage', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  const manager = new IngestionLeaseManager({
    provider,
    ownerId: 'worker-long-run',
    ttlMs: 60,
    heartbeatIntervalMs: 20,
  })

  await manager.start()
  const initialLease = manager.getLease()
  assert.ok(initialLease)

  // Stage runs for 100ms (longer than the initial 60ms TTL!)
  await new Promise((r) => setTimeout(r, 100))

  // Heartbeat should have renewed expiresAt
  const renewedLease = manager.getLease()
  assert.ok(renewedLease)
  assert.ok(renewedLease.expiresAt > initialLease.expiresAt, 'Heartbeat must have extended expiresAt')
  assert.equal(manager.isLeaseLost(), false)
  assert.doesNotThrow(() => manager.assertValid())

  await manager.stop()
})

test('Phase 4.2.5 Reg 11: Lost lease prevents subsequent Vectorize writes and D1 commits', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  const manager = new IngestionLeaseManager({
    provider,
    ownerId: 'worker-failing',
    ttlMs: 20,
  })
  await manager.start()

  const storageProvider = new CloudflareStorageProvider({
    accountId: 'acc',
    apiToken: 'tok',
    d1DatabaseId: 'db',
    vectorizeIndexName: 'idx',
    leaseManager: manager,
  })

  // Simulate lease loss (e.g. heartbeat failure)
  manager['isLost'] = true
  manager['lostReason'] = 'Network timeout contacting D1'

  const dummyChunk: IngestionChunk = {
    chunkId: 'chk-test',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourceTitle: 'Title',
    sectionHierarchy: ['Root'],
    topics: ['t1'],
    content: 'Content',
    contentHash: 'hash',
    tokenCount: 2,
    charCount: 7,
    sequenceIndex: 0,
  }

  // saveChunks must immediately abort without writing to Vectorize or D1
  await assert.rejects(async () => {
    await storageProvider.saveChunks('doc-1', [dummyChunk], [new Array(768).fill(0.1)])
  }, LockLostError)

  // saveDocument must also abort
  await assert.rejects(async () => {
    await storageProvider.saveDocument({
      documentId: 'doc-1',
      sourceId: 'src-1',
      title: 'T',
      canonicalUrl: 'https://example.com',
      publisher: 'Pub',
      sourceType: 'whitepaper',
      topics: ['t'],
      licensingTier: 'open-access',
    })
  }, LockLostError)
})

test('Phase 4.2.5 Reg 12: Compensation and stale pruning respect lease ownership', async () => {
  const provider = new MemoryIngestionLeaseProvider()
  const manager = new IngestionLeaseManager({
    provider,
    ownerId: 'worker-comp',
    ttlMs: 10_000,
  })
  await manager.start()

  let d1InsertAttempted = false
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { processedUpToMutation: 'mut-upsert-ok' } }),
        } as unknown as Response
      }
      if (url.includes('/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-upsert-ok' } }),
        } as unknown as Response
      }
      if (url.includes('/d1/database/db/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id FROM chunks') || body.sql?.includes('SELECT ingestion_status')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          d1InsertAttempted = true
          // Simulate D1 failure AND lease loss concurrently!
          manager['isLost'] = true
          manager['lostReason'] = 'Lease expired during D1 lock wait'
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 write conflict',
          } as unknown as Response
        }
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const storageProvider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'db',
      vectorizeIndexName: 'idx',
      leaseManager: manager,
    })

    const dummyChunk: IngestionChunk = {
      chunkId: 'chk-comp-fail',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['t1'],
      content: 'Content',
      contentHash: 'hash',
      tokenCount: 2,
      charCount: 7,
      sequenceIndex: 0,
    }

    // Must fail closed without running compensation because lease was lost!
    await assert.rejects(async () => {
      await storageProvider.saveChunks('doc-1', [dummyChunk], [new Array(768).fill(0.1)])
    }, /compensation aborted because ingestion lease was lost/i)

    assert.equal(d1InsertAttempted, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.5 Reg 13: Crash/restart reconciliation repairs partially persisted cross-store state', async () => {
  const originalFetch = globalThis.fetch
  let d1ChunkInsertExecuted = false
  let documentCompleted = false

  try {
    const existingVector = new Array(768).fill(0.42)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { processedUpToMutation: 'mut-reconciled' } }),
        } as unknown as Response
      }
      if (url.includes('/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-reconciled' } }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-idx/get_by_ids')) {
        // Vectorize already has vector from previous crashed run
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                id: 'chk-crash-1',
                values: existingVector,
                metadata: {
                  sourceId: 'src-1',
                  documentId: 'doc-crashed',
                  sectionTitle: 'Title',
                  topics: 't1',
                  charCount: 7,
                },
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/d1/database/test-db/query')) {
        const body = JSON.parse(String(init?.body))
        // D1 has no chunks yet because of crash
        if (body.sql?.includes('SELECT chunk_id, content_hash')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          d1ChunkInsertExecuted = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'completed'")) {
          documentCompleted = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
      }
      return { ok: true, status: 200, json: async () => ({ success: true, result: [] }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'acc',
      apiToken: 'tok',
      d1DatabaseId: 'test-db',
      vectorizeIndexName: 'test-idx',
    })

    const crashedChunk: IngestionChunk = {
      chunkId: 'chk-crash-1',
      documentId: 'doc-crashed',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['t1'],
      content: 'Content',
      contentHash: 'hash-crashed',
      tokenCount: 2,
      charCount: 7,
      sequenceIndex: 0,
    }

    // Step 1: Reconcile discovers vector exists in Vectorize but missing in D1
    const report = await provider.reconcileChunks([crashedChunk])
    assert.equal(report.chunksNeedingEmbedding.length, 0, 'Must NOT re-embed existing vector')
    assert.equal(report.chunksWithExistingVectors.length, 1)
    assert.equal(report.chunksWithExistingVectors[0]?.action, 'repair_d1')

    // Step 2: Complete persistence using existing vector
    await provider.saveChunks('doc-crashed', [crashedChunk], [report.chunksWithExistingVectors[0]!.vector], ['chk-crash-1'])
    assert.equal(d1ChunkInsertExecuted, true, 'Missing D1 chunk was repaired')
    assert.equal(documentCompleted, true, 'Document marked completed')
  } finally {
    globalThis.fetch = originalFetch
  }
})
