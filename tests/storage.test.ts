/**
 * Storage Provider Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chunkDocument } from '../ingestion/chunker.ts'
import { parseSourceDocument } from '../ingestion/parser.ts'
import {
  CloudflareStorageProvider,
  DryRunStorageProvider,
} from '../ingestion/storage.ts'

test('DryRunStorageProvider saves documents and tracks content hashes and status', async () => {
  const storage = new DryRunStorageProvider()

  assert.equal(await storage.checkDocumentHash('doc-1'), null)

  await storage.saveDocument({
    documentId: 'doc-1',
    sourceId: 'src-1',
    title: 'Doc Title',
    canonicalUrl: 'https://example.com/doc',
    publisher: 'Publisher',
    sourceType: 'paper',
    topics: ['consistent-hashing'],
    licensingTier: 'open-access',
    contentHash: 'hash-abc-123',
  })

  assert.equal(await storage.checkDocumentHash('doc-1'), 'hash-abc-123')
  assert.equal(storage.savedDocuments.length, 1)
  assert.equal(storage.documentStatuses.get('doc-1'), 'pending')

  await storage.markDocumentCompleted('doc-1', 5)
  assert.equal(storage.documentStatuses.get('doc-1'), 'completed')
})

test('DryRunStorageProvider saves chunks, prunes stale chunks, and indexes hashes', async () => {
  const storage = new DryRunStorageProvider()
  const doc = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: '# Dynamo\n\nConsistent hashing ring distributes data items.\n\nVirtual nodes prevent hotspot formation.',
  })
  const chunks = chunkDocument(doc)
  const mockVectors = chunks.map(() => new Array(768).fill(0.5))

  const result1 = await storage.saveChunks(doc.documentId, chunks, mockVectors)
  assert.equal(result1.d1Planned, chunks.length)
  assert.equal(result1.vectorizePlanned, chunks.length)
  assert.equal(result1.staleChunksPruned, 0)
  assert.equal(storage.savedChunks.length, chunks.length)
  assert.equal(storage.savedVectorRecords.length, chunks.length)

  // Verify vector record fields
  const firstVector = storage.savedVectorRecords[0]
  assert.ok(firstVector)
  assert.equal(firstVector.id, chunks[0]?.chunkId)
  assert.equal(firstVector.values.length, 768)
  assert.equal(firstVector.metadata?.sourceId, 'src-amazon-dynamo-2007')

  // Check deduplication set
  const firstHash = chunks[0]?.contentHash ?? ''
  const checkHashes = await storage.checkChunkHashes([firstHash, 'non-existent-hash'])
  assert.equal(checkHashes.has(firstHash), true)
  assert.equal(checkHashes.has('non-existent-hash'), false)

  // Re-ingest with only 1 chunk to test stale chunk pruning
  const singleChunk = [chunks[0]!]
  const singleVector = [mockVectors[0]!]
  const result2 = await storage.saveChunks(doc.documentId, singleChunk, singleVector)
  assert.equal(result2.staleChunksPruned, chunks.length - 1)
  assert.equal(storage.savedChunks.length, 1)
})

test('DryRunStorageProvider throws when chunk count does not match vector count', async () => {
  const storage = new DryRunStorageProvider()
  const doc = parseSourceDocument({
    sourceId: 'src-amazon-dynamo-2007',
    content: '# Dynamo\n\nConsistent hashing text.',
  })
  const chunks = chunkDocument(doc)

  await assert.rejects(async () => {
    await storage.saveChunks(doc.documentId, chunks, [])
  }, /does not match vector count/i)
})

test('CloudflareStorageProvider executes compensating rollback on Vectorize if D1 fails', async () => {
  const originalFetch = globalThis.fetch
  const deletedVectorIds: string[] = []
  let d1InsertAttempted = false
  let statusUpdatedToFailed = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      // 1. Vectorize upsert endpoint -> succeed
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1 } }),
        } as unknown as Response
      }

      // 2. Vectorize delete_by_ids endpoint -> capture deleted IDs
      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        const body = JSON.parse(String(init?.body))
        if (Array.isArray(body?.ids)) {
          deletedVectorIds.push(...body.ids)
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      // 3. D1 query endpoint -> simulate failure
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes("ingestion_status = 'failed'")) {
          statusUpdatedToFailed = true
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [{ results: [] }] }),
          } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          d1InsertAttempted = true
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 database write error: disk quota or transaction lock',
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-account',
      apiToken: 'test-token',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const doc = parseSourceDocument({
      sourceId: 'src-amazon-dynamo-2007',
      content: '# Compensation\n\nDistributed rollback test.',
    })
    const chunks = chunkDocument(doc)
    const vectors = chunks.map(() => new Array(768).fill(0.1))

    await assert.rejects(async () => {
      await provider.saveChunks(doc.documentId, chunks, vectors)
    }, /D1 database write error/i)

    // Verification:
    assert.equal(d1InsertAttempted, true)
    // Rollback must have called Vectorize delete_by_ids with the chunk IDs
    assert.ok(deletedVectorIds.length > 0)
    assert.equal(deletedVectorIds[0], chunks[0]?.chunkId)
    assert.equal(statusUpdatedToFailed, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('CloudflareStorageProvider preserves pre-existing vectors and restores their embeddings when update D1 write fails', async () => {
  const originalFetch = globalThis.fetch
  const deletedVectorIds: string[] = []
  let documentFailedCalled = false
  let documentCompletedPreserved = false

  // Track the actual Vectorize index state in memory to verify embedding preservation
  const previousEmbedding = new Array(768).fill(0.99)
  const vectorStore = new Map<string, readonly number[]>()
  vectorStore.set('chk-existing-1', previousEmbedding)

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        const body = JSON.parse(String(init?.body))
        const requestedIds: string[] = body?.ids ?? []
        const result = requestedIds
          .filter((id) => vectorStore.has(id))
          .map((id) => ({
            id,
            values: vectorStore.get(id)!,
            metadata: { sourceId: 'src-1' },
          }))
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        const lines = String(init?.body).split('\n').filter(Boolean)
        for (const line of lines) {
          const rec = JSON.parse(line)
          if (rec?.id && Array.isArray(rec?.values)) {
            vectorStore.set(rec.id, rec.values)
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        const body = JSON.parse(String(init?.body))
        if (Array.isArray(body?.ids)) {
          for (const id of body.ids) {
            deletedVectorIds.push(id)
            vectorStore.delete(id)
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        // Querying existing chunks: pretend chk-existing-1 already exists!
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-existing-1' }] }],
            }),
          } as unknown as Response
        }
        // Querying document status: pretend it was already 'completed' with 1 chunk!
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ ingestion_status: 'completed', chunk_count: 1 }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'failed'")) {
          documentFailedCalled = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'completed'")) {
          documentCompletedPreserved = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          // Simulate failure during D1 insert
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 transaction lock timeout',
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunks = [
      {
        chunkId: 'chk-existing-1', // Pre-existing chunk
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Title',
        sectionHierarchy: ['Root'],
        topics: ['consistent-hashing'],
        content: 'Existing content',
        contentHash: 'hash-1',
        charCount: 16,
        tokenCount: 4,
        sequenceIndex: 0,
      },
      {
        chunkId: 'chk-new-2', // Genuinely new chunk
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Title',
        sectionHierarchy: ['Root'],
        topics: ['consistent-hashing'],
        content: 'New content',
        contentHash: 'hash-2',
        charCount: 11,
        tokenCount: 3,
        sequenceIndex: 1,
      },
    ]
    const replacementEmbedding = new Array(768).fill(0.1)
    const newChunkEmbedding = new Array(768).fill(0.2)
    const vectors = [replacementEmbedding, newChunkEmbedding]

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', chunks, vectors, ['chk-existing-1', 'chk-new-2'])
    }, /D1 chunk persistence failed/i)

    // Verification:
    // 1. Only chk-new-2 was deleted during rollback, removing it from Vectorize!
    assert.deepEqual(deletedVectorIds, ['chk-new-2'])
    assert.equal(vectorStore.has('chk-new-2'), false)

    // 2. chk-existing-1 was NEVER passed to deleteVectorizeRecords!
    assert.equal(deletedVectorIds.includes('chk-existing-1'), false)

    // 3. ACTUAL PRESERVATION GUARANTEE:
    // chk-existing-1's embedding in Vectorize must match its previous embedding (0.99),
    // NOT the replacement embedding (0.1) that was written before D1 failed!
    assert.deepEqual(vectorStore.get('chk-existing-1'), previousEmbedding)
    assert.notDeepEqual(vectorStore.get('chk-existing-1'), replacementEmbedding)

    // 4. Document status was NOT demoted to failed because it was already completed
    assert.equal(documentFailedCalled, false)
    assert.equal(documentCompletedPreserved, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('CloudflareStorageProvider does not delete any vectors when a forced re-ingestion D1 write fails', async () => {
  const originalFetch = globalThis.fetch
  const deletedVectorIds: string[] = []
  let documentFailedCalled = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        const body = JSON.parse(String(init?.body))
        if (Array.isArray(body?.ids)) {
          deletedVectorIds.push(...body.ids)
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        // Both chunks already exist in D1!
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-1' }, { chunk_id: 'chk-2' }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ ingestion_status: 'completed', chunk_count: 2 }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'failed'")) {
          documentFailedCalled = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 write error',
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunks = [
      {
        chunkId: 'chk-1',
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Title',
        sectionHierarchy: ['Root'],
        topics: ['consistent-hashing'],
        content: 'Content 1',
        contentHash: 'hash-1',
        charCount: 9,
        tokenCount: 3,
        sequenceIndex: 0,
      },
      {
        chunkId: 'chk-2',
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Title',
        sectionHierarchy: ['Root'],
        topics: ['consistent-hashing'],
        content: 'Content 2',
        contentHash: 'hash-2',
        charCount: 9,
        tokenCount: 3,
        sequenceIndex: 1,
      },
    ]
    const vectors = [new Array(768).fill(0.1), new Array(768).fill(0.2)]

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', chunks, vectors, ['chk-1', 'chk-2'])
    }, /D1 chunk persistence failed/i)

    // Verification: Zero vectors were deleted because both were pre-existing!
    assert.equal(deletedVectorIds.length, 0)
    assert.equal(documentFailedCalled, false)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('CloudflareStorageProvider safely prunes stale chunks and vectors only post-commit', async () => {
  const originalFetch = globalThis.fetch
  const prunedVectorIds: string[] = []
  let upsertCommittedBeforePrune = false
  let d1InsertCommittedBeforePrune = false
  let d1PruneExecuted = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        upsertCommittedBeforePrune = true
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        // Pruning must only occur AFTER D1 insert succeeded
        assert.equal(upsertCommittedBeforePrune, true)
        assert.equal(d1InsertCommittedBeforePrune, true)
        const body = JSON.parse(String(init?.body))
        if (Array.isArray(body?.ids)) {
          prunedVectorIds.push(...body.ids)
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true }),
        } as unknown as Response
      }

      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        // Old document had chk-1, chk-stale-2
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-1' }, { chunk_id: 'chk-stale-2' }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ ingestion_status: 'completed', chunk_count: 2 }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          d1InsertCommittedBeforePrune = true
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
        if (body.sql?.includes('DELETE FROM chunks WHERE chunk_id IN')) {
          assert.equal(d1InsertCommittedBeforePrune, true)
          d1PruneExecuted = true
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, result: [] }),
          } as unknown as Response
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, result: [] }),
      } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    // New version has chk-1 and chk-new-3; chk-stale-2 is no longer in allDocumentChunkIds!
    const newChunk = {
      chunkId: 'chk-new-3',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['consistent-hashing'],
      content: 'New content 3',
      contentHash: 'hash-3',
      charCount: 13,
      tokenCount: 4,
      sequenceIndex: 1,
    }

    const result = await provider.saveChunks('doc-1', [newChunk], [new Array(768).fill(0.3)], [
      'chk-1',
      'chk-new-3',
    ])

    assert.equal(result.d1Saved, 1)
    assert.equal(result.staleChunksPruned, 1)
    assert.deepEqual(prunedVectorIds, ['chk-stale-2'])
    assert.equal(d1PruneExecuted, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Recovery after a partial write restores document to completed status upon retry', async () => {
  const storage = new DryRunStorageProvider()
  const docMetadata = {
    documentId: 'doc-recover-1',
    sourceId: 'src-1',
    title: 'Doc Title',
    canonicalUrl: 'https://example.com/doc',
    publisher: 'Publisher',
    sourceType: 'paper' as const,
    topics: ['consistent-hashing'],
    licensingTier: 'open-access' as const,
    contentHash: 'hash-abc',
  }

  // Attempt 1: Start ingestion in pending, but fails before saveChunks
  await storage.saveDocument(docMetadata, 'pending')
  assert.equal(storage.documentStatuses.get('doc-recover-1'), 'pending')
  await storage.markDocumentFailed('doc-recover-1')
  assert.equal(storage.documentStatuses.get('doc-recover-1'), 'failed')

  // Attempt 2 (Recovery run): Retrying the document
  await storage.saveDocument(docMetadata, 'pending')
  const chunk = {
    chunkId: 'chk-rec-1',
    documentId: 'doc-recover-1',
    sourceId: 'src-1',
    sourceTitle: 'Doc Title',
    sectionHierarchy: ['Root'],
    topics: ['consistent-hashing'],
    content: 'Content recovered',
    contentHash: 'hash-abc',
    charCount: 17,
    tokenCount: 5,
    sequenceIndex: 0,
  }
  const result = await storage.saveChunks('doc-recover-1', [chunk], [new Array(768).fill(0.5)], [
    'chk-rec-1',
  ])

  assert.equal(result.d1Planned, 1)
  assert.equal(storage.documentStatuses.get('doc-recover-1'), 'completed')
  assert.equal(storage.savedChunks.length, 1)
})

