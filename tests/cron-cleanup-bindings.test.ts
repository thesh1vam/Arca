/**
 * Arca Cron Cleanup Native Edge Bindings Tests (Stage 4 PR 1)
 *
 * Verifies:
 * 1. GET /api/cron/cleanup reports configured: true and status: 'ok' with native
 *    env.DB + env.VECTORIZE (or env.VECTOR_INDEX) bindings and no REST credentials.
 * 2. GET /api/cron/cleanup reports configured: false and status: 'degraded' when
 *    native bindings are incomplete and REST credentials are absent.
 * 3. POST /api/cron/cleanup acquires and releases the ingestion lease via env.DB.prepare(...)
 *    and executes pruneOrphanedChunks() via native DB + VECTORIZE bindings without REST calls.
 * 4. POST /api/cron/cleanup returns HTTP 409 Conflict when an active lease is held in env.DB.
 * 5. POST /api/cron/cleanup preserves fail-closed CRON_SECRET verification with native bindings.
 * 6. Native bindings take precedence over REST credentials when both are present.
 * 7. CloudflareStorageProvider native binding mode handles fail-closed mutation checks and Float32Array records.
 */

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { handleCleanupGet, handleCleanupPost } from '../app/api/cron/cleanup/handler.ts'
import type { CloudflareEnv } from '../generation/env.ts'
import {
  CloudflareStorageProvider,
  type StorageD1DatabaseBinding,
  type StorageVectorizeBinding,
} from '../ingestion/storage.ts'

function createCleanupTestDb(): DatabaseSync {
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
    CREATE INDEX IF NOT EXISTS idx_ingestion_locks_expires ON ingestion_locks(expires_at);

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
  `)
  return db
}

function createD1BindingAdapter(db: DatabaseSync): StorageD1DatabaseBinding {
  const executeQuery = async <T = Record<string, unknown>>(
    query: string,
    values: readonly unknown[]
  ) => {
    const trimmed = query.trim().toUpperCase()
    const isSelectOrReturning =
      trimmed.startsWith('SELECT') || trimmed.includes('RETURNING')
    const stmt = db.prepare(query)
    const sqlParams = values as (string | number | null)[]
    if (isSelectOrReturning) {
      const rows = stmt.all(...sqlParams) as unknown as T[]
      return { results: rows, success: true }
    }
    stmt.run(...sqlParams)
    return { results: [] as T[], success: true }
  }

  const makeStatement = (
    query: string,
    boundValues: readonly unknown[]
  ): ReturnType<StorageD1DatabaseBinding['prepare']> => ({
    bind(...nextValues: readonly unknown[]) {
      return makeStatement(query, nextValues)
    },
    all<T = Record<string, unknown>>() {
      return executeQuery<T>(query, boundValues)
    },
  })

  return {
    prepare(query: string) {
      return makeStatement(query, [])
    },
  }
}

function seedOrphanScenario(db: DatabaseSync): void {
  db.prepare(`
    INSERT INTO documents (
      document_id, source_id, title, canonical_url, publisher,
      source_type, topics_json, licensing_tier, content_hash,
      ingestion_status, chunk_count, ingested_at, active_generation
    ) VALUES (
      'doc-alpha', 'src-1', 'Alpha Doc', 'https://example.com/alpha', 'Pub',
      'documentation', '["raft"]', 'open', 'hash-doc-alpha',
      'completed', 1, 1000, 2
    );
  `).run()

  // Active chunk in generation 2
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (
      'chk-active', 'doc-alpha', 'src-1', 'Alpha Doc', 'Active Section',
      '["Active Section"]', 1, '["raft"]', 'Active content',
      'hash-active', 4, 14, '@cf/baai/bge-base-en-v1.5',
      768, 1000, 2
    );
  `).run()

  // Orphaned chunk remaining from generation 1
  db.prepare(`
    INSERT INTO chunks (
      chunk_id, document_id, source_id, source_title, section_title,
      section_hierarchy_json, page_number, topics_json, content,
      content_hash, token_count, char_count, embedding_model,
      vector_dimensions, ingested_at, generation
    ) VALUES (
      'chk-orphan', 'doc-alpha', 'src-1', 'Alpha Doc', 'Stale Section',
      '["Stale Section"]', 1, '["raft"]', 'Stale content',
      'hash-orphan', 4, 13, '@cf/baai/bge-base-en-v1.5',
      768, 900, 1
    );
  `).run()
}

test('GET /api/cron/cleanup reports configured: true when native DB + VECTORIZE bindings exist without REST credentials', async () => {
  const db = createCleanupTestDb()
  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
    describe: async () => ({ vectorCount: 0, dimensions: 768, processedUpToMutation: 'm0' }),
    deleteByIds: async () => ({ mutationId: 'm0' }),
  } satisfies StorageVectorizeBinding

  const req = new Request('http://localhost/api/cron/cleanup', {
    method: 'GET',
    headers: { Authorization: 'Bearer test-cron-secret' },
  })
  const res = await handleCleanupGet(req, {
    CRON_SECRET: 'test-cron-secret',
    DB: createD1BindingAdapter(db),
    VECTORIZE: mockVectorize,
  })

  assert.equal(res.status, 200)
  const body = (await res.json()) as {
    status: string
    configured: boolean
    diagnosticOnly: boolean
  }
  assert.equal(body.status, 'ok')
  assert.equal(body.configured, true)
  assert.equal(body.diagnosticOnly, true)
})

test('GET /api/cron/cleanup reports configured: true when native DB + VECTOR_INDEX alias bindings exist', async () => {
  const db = createCleanupTestDb()
  const mockVectorIndex = {
    query: async () => ({ count: 0, matches: [] }),
  } satisfies StorageVectorizeBinding

  const req = new Request('http://localhost/api/cron/cleanup', {
    method: 'GET',
    headers: { Authorization: 'Bearer test-cron-secret' },
  })
  const res = await handleCleanupGet(req, {
    CRON_SECRET: 'test-cron-secret',
    DB: createD1BindingAdapter(db),
    VECTOR_INDEX: mockVectorIndex,
  })

  assert.equal(res.status, 200)
  const body = (await res.json()) as { status: string; configured: boolean }
  assert.equal(body.status, 'ok')
  assert.equal(body.configured, true)
})

test('GET /api/cron/cleanup reports degraded when only partial native bindings exist without REST credentials', async () => {
  const db = createCleanupTestDb()
  const req = new Request('http://localhost/api/cron/cleanup', {
    method: 'GET',
    headers: { Authorization: 'Bearer test-cron-secret' },
  })

  const resDbOnly = await handleCleanupGet(req, {
    CRON_SECRET: 'test-cron-secret',
    DB: createD1BindingAdapter(db),
  })
  assert.equal(resDbOnly.status, 200)
  const bodyDbOnly = (await resDbOnly.json()) as { status: string; configured: boolean }
  assert.equal(bodyDbOnly.status, 'degraded')
  assert.equal(bodyDbOnly.configured, false)
})

test('POST /api/cron/cleanup preserves fail-closed CRON_SECRET checks with native bindings', async () => {
  const origSecret = process.env.CRON_SECRET
  delete process.env.CRON_SECRET
  const db = createCleanupTestDb()
  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
  } satisfies StorageVectorizeBinding

  try {
    const reqUnconfigured = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer test-secret' },
    })
    const resUnconfigured = await handleCleanupPost(reqUnconfigured, {
      DB: createD1BindingAdapter(db),
      VECTORIZE: mockVectorize,
    })
    assert.equal(resUnconfigured.status, 500)

    const reqUnauthorized = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-secret' },
    })
    const resUnauthorized = await handleCleanupPost(reqUnauthorized, {
      DB: createD1BindingAdapter(db),
      VECTORIZE: mockVectorize,
      CRON_SECRET: 'correct-secret',
    })
    assert.equal(resUnauthorized.status, 401)
  } finally {
    if (origSecret !== undefined) {
      process.env.CRON_SECRET = origSecret
    } else {
      delete process.env.CRON_SECRET
    }
  }
})

test('POST /api/cron/cleanup executes lease and orphan pruning using native DB + VECTORIZE without REST calls', async () => {
  const db = createCleanupTestDb()
  seedOrphanScenario(db)

  const deletedVectorIds: string[] = []
  let describeCalls = 0
  const mutationId = 'mut-native-delete-1'

  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
    async deleteByIds(ids: string[]) {
      deletedVectorIds.push(...ids)
      return { mutationId }
    },
    async describe() {
      describeCalls++
      return {
        vectorCount: 1,
        dimensions: 768,
        processedUpToMutation: mutationId,
        processedUpToDatetime: new Date().toISOString(),
      }
    },
  } satisfies StorageVectorizeBinding

  const originalFetch = globalThis.fetch
  let fetchCalled = false
  globalThis.fetch = (async () => {
    fetchCalled = true
    throw new Error('REST API fetch must not be called when native bindings are configured')
  }) as typeof fetch

  try {
    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer native-cron-secret' },
    })
    const env: CloudflareEnv = {
      DB: createD1BindingAdapter(db),
      VECTORIZE: mockVectorize,
      CRON_SECRET: 'native-cron-secret',
    }
    const res = await handleCleanupPost(req, env)

    assert.equal(res.status, 200)
    const body = (await res.json()) as { success: boolean; prunedChunks: number }
    assert.equal(body.success, true)
    assert.equal(body.prunedChunks, 1)
    assert.equal(fetchCalled, false, 'Must use native bindings rather than REST fetch')

    // Active chunk must remain; orphaned chunk must be deleted from D1
    const remainingChunks = db
      .prepare('SELECT chunk_id, generation FROM chunks ORDER BY chunk_id')
      .all() as { chunk_id: string; generation: number }[]
    assert.equal(remainingChunks.length, 1)
    assert.equal(remainingChunks[0]?.chunk_id, 'chk-active')
    assert.equal(remainingChunks[0]?.generation, 2)

    // Vectorize deleteByIds must only target orphaned chunk vectors, never chk-active
    assert.ok(deletedVectorIds.includes('doc-alpha:chk-orphan:g1'))
    assert.ok(deletedVectorIds.includes('chk-orphan'))
    assert.equal(deletedVectorIds.some((id) => id.includes('chk-active')), false)
    assert.ok(describeCalls >= 1, 'Must verify Vectorize mutation via describe()')

    // Lease must be cleanly released on completion
    const locks = db.prepare('SELECT * FROM ingestion_locks').all()
    assert.equal(locks.length, 0, 'Ingestion lease must be released after cleanup completes')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('POST /api/cron/cleanup returns 409 Conflict when native DB holds an active ingestion lease', async () => {
  const db = createCleanupTestDb()
  seedOrphanScenario(db)

  const now = Date.now()
  db.prepare(`
    INSERT INTO ingestion_locks (lock_id, owner_id, generation, acquired_at, renewed_at, expires_at)
    VALUES ('arca_ingestion_primary', 'active-ingestor-1', 7, ?, ?, ?);
  `).run(now - 2000, now - 500, now + 45_000)

  let deleteByIdsCalled = false
  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
    async deleteByIds() {
      deleteByIdsCalled = true
      return { mutationId: 'should-not-happen' }
    },
  } satisfies StorageVectorizeBinding

  const req = new Request('http://localhost/api/cron/cleanup', {
    method: 'POST',
    headers: { authorization: 'Bearer native-cron-secret' },
  })
  const res = await handleCleanupPost(req, {
    DB: createD1BindingAdapter(db),
    VECTORIZE: mockVectorize,
    CRON_SECRET: 'native-cron-secret',
  })

  assert.equal(res.status, 409)
  const body = (await res.json()) as { success: boolean; error: string }
  assert.equal(body.success, false)
  assert.match(body.error, /Ingestion lease currently held by another worker/i)
  assert.equal(deleteByIdsCalled, false)

  // Both chunks must remain untouched in D1
  const chunkCount = (db.prepare('SELECT COUNT(*) AS cnt FROM chunks').get() as { cnt: number }).cnt
  assert.equal(chunkCount, 2)
})

test('POST /api/cron/cleanup prefers native bindings even when REST credentials are also present', async () => {
  const db = createCleanupTestDb()
  seedOrphanScenario(db)

  let nativeDeleteCalled = false
  const mockVectorize = {
    query: async () => ({ count: 0, matches: [] }),
    async deleteByIds() {
      nativeDeleteCalled = true
      return { mutationId: 'mut-prefer-native' }
    },
    async describe() {
      return { processedUpToMutation: 'mut-prefer-native' }
    },
  } satisfies StorageVectorizeBinding

  const originalFetch = globalThis.fetch
  let restFetchCalled = false
  globalThis.fetch = (async () => {
    restFetchCalled = true
    throw new Error('REST API should not be invoked when native bindings are available')
  }) as typeof fetch

  try {
    const req = new Request('http://localhost/api/cron/cleanup', {
      method: 'POST',
      headers: { authorization: 'Bearer dual-secret' },
    })
    const res = await handleCleanupPost(req, {
      DB: createD1BindingAdapter(db),
      VECTORIZE: mockVectorize,
      CLOUDFLARE_ACCOUNT_ID: 'acc-123',
      CLOUDFLARE_API_TOKEN: 'tok-123',
      CLOUDFLARE_D1_DATABASE_ID: 'd1-123',
      CRON_SECRET: 'dual-secret',
    })

    assert.equal(res.status, 200)
    const body = (await res.json()) as { success: boolean; prunedChunks: number }
    assert.equal(body.success, true)
    assert.equal(body.prunedChunks, 1)
    assert.equal(nativeDeleteCalled, true)
    assert.equal(restFetchCalled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('CloudflareStorageProvider native binding mode converts Float32Array vectors and fails closed without mutationId', async () => {
  const db = createCleanupTestDb()
  const vecValues = new Float32Array(768).fill(0.25)

  const storageWithBadDelete = new CloudflareStorageProvider({
    binding: createD1BindingAdapter(db),
    vectorizeBinding: {
      query: async () => ({ count: 0, matches: [] }),
      getByIds: async () => [
        {
          id: 'doc-1:chk-1:g1',
          values: vecValues,
          metadata: {
            sourceId: 'src-1',
            documentId: 'doc-1',
            sectionTitle: 'Sec',
            topics: 'raft',
            charCount: 10,
          },
        },
      ],
      deleteByIds: async () => ({ ids: ['chk-1'], count: 1 }),
    },
    mutationPollIntervalMs: 5,
    mutationMaxWaitMs: 50,
  })

  // Verify reconcileChunks handles Float32Array values returned from native getByIds
  const report = await storageWithBadDelete.reconcileChunks([
    {
      chunkId: 'chk-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Doc 1',
      sectionTitle: 'Sec',
      sectionHierarchy: ['Sec'],
      topics: ['raft'],
      content: '0123456789',
      contentHash: 'hash-1',
      tokenCount: 3,
      charCount: 10,
      sequenceIndex: 0,
    },
  ])
  assert.equal(report.chunksWithExistingVectors.length, 1)
  assert.equal(report.chunksWithExistingVectors[0]?.vector.length, 768)

  // Verify pruneOrphanedChunks fails closed if deleteByIds does not return mutationId
  seedOrphanScenario(db)
  await assert.rejects(async () => {
    await storageWithBadDelete.pruneOrphanedChunks()
  }, /did not return a valid mutationId/i)
})
