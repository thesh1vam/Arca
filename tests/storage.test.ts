/**
 * Storage Provider Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { chunkDocument, CANONICAL_CHUNK_OPTIONS } from '../ingestion/chunker.ts'
import { parseSourceDocument } from '../ingestion/parser.ts'
import {
  CloudflareStorageProvider,
  DryRunStorageProvider,
} from '../ingestion/storage.ts'
import { getVerifiedCorpusChunks, getExpandedCorpusChunks } from '../evaluation/corpus.ts'
import { ARCA_APPROVED_SEEDS } from '../ingestion/seeds.ts'
import type { IngestionChunk } from '../ingestion/types.ts'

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

  let currentMutation = 'mut-test-upsert'
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: currentMutation },
          }),
        } as unknown as Response
      }

      // 1. Vectorize upsert endpoint -> succeed
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        currentMutation = 'mut-test-upsert'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-test-upsert' } }),
        } as unknown as Response
      }

      // 2. Vectorize delete_by_ids endpoint -> capture deleted IDs
      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        const body = JSON.parse(String(init?.body))
        if (Array.isArray(body?.ids)) {
          deletedVectorIds.push(...body.ids)
        }
        currentMutation = 'mut-test-del'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-test-del' } }),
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

  let currentMutation = 'mut-restore-test'
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: currentMutation },
          }),
        } as unknown as Response
      }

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
        currentMutation = 'mut-restore-upsert'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: lines.length, mutationId: 'mut-restore-upsert' } }),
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
        currentMutation = 'mut-restore-del'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-restore-del' } }),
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
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-force-1' },
          }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 2, mutationId: 'mut-force-1' } }),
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

  let currentMutation = 'mut-prune-test'
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: currentMutation },
          }),
        } as unknown as Response
      }

      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        upsertCommittedBeforePrune = true
        currentMutation = 'mut-upsert-prune'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-upsert-prune' } }),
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
        currentMutation = 'mut-del-prune'
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-del-prune' } }),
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
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-stale-2' }], meta: { changes: 1 } }],
            }),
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
    assert.deepEqual(prunedVectorIds, ['doc-1:chk-stale-2:g1', 'chk-stale-2'])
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

test('Phase 4.2.1 Reg 1: D1 chunk exists but Vectorize vector is missing -> flagged for embedding and vector repair', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        // Return existing D1 row
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                results: [
                  {
                    chunk_id: 'chk-reg1-1',
                    content_hash: 'hash-reg1-1',
                    section_title: 'Title',
                    topics_json: JSON.stringify(['consistent-hashing']),
                    char_count: 14,
                  },
                ],
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        // Vectorize has NO vector for this ID!
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: [] }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg1-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['consistent-hashing'],
      content: 'Sample content',
      contentHash: 'hash-reg1-1',
      charCount: 14,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    const report = await provider.reconcileChunks([chunk])
    assert.equal(report.fullyConsistentChunkIds.has('chk-reg1-1'), false)
    assert.equal(report.chunksNeedingEmbedding.length, 1)
    assert.equal(report.chunksNeedingEmbedding[0]?.chunkId, 'chk-reg1-1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 2: Vectorize vector exists but D1 chunk is missing -> reuses vector to write D1 without calling AI', async () => {
  const originalFetch = globalThis.fetch
  try {
    const existingVector = new Array(768).fill(0.42)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        // D1 has NO chunk row
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [{ results: [] }],
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        // Vectorize has valid vector!
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                id: 'chk-reg2-1',
                values: existingVector,
                metadata: {
                  sourceId: 'src-1',
                  documentId: 'doc-1',
                  sectionTitle: 'Title',
                  topics: 'consistent-hashing',
                  charCount: 14,
                },
              },
            ],
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg2-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['consistent-hashing'],
      content: 'Sample content',
      contentHash: 'hash-reg2-1',
      charCount: 14,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    const report = await provider.reconcileChunks([chunk])
    assert.equal(report.fullyConsistentChunkIds.has('chk-reg2-1'), false)
    assert.equal(report.chunksNeedingEmbedding.length, 0)
    assert.equal(report.chunksWithExistingVectors.length, 1)
    assert.equal(report.chunksWithExistingVectors[0]?.action, 'repair_d1')
    assert.deepEqual(report.chunksWithExistingVectors[0]?.vector, existingVector)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 3: Content matches but metadata differs -> detected as metadata drift and repaired', async () => {
  const originalFetch = globalThis.fetch
  try {
    const existingVector = new Array(768).fill(0.33)
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        // D1 has old section title
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                results: [
                  {
                    chunk_id: 'chk-reg3-1',
                    content_hash: 'hash-reg3-1',
                    section_title: 'Old Title',
                    topics_json: JSON.stringify(['consistent-hashing']),
                    char_count: 14,
                  },
                ],
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                id: 'chk-reg3-1',
                values: existingVector,
                metadata: {
                  sourceId: 'src-1',
                  documentId: 'doc-1',
                  sectionTitle: 'Old Title',
                  topics: 'consistent-hashing',
                  charCount: 14,
                },
              },
            ],
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg3-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionTitle: 'New Refined Title', // Changed metadata!
      sectionHierarchy: ['Root'],
      topics: ['consistent-hashing'],
      content: 'Sample content',
      contentHash: 'hash-reg3-1', // Content unchanged
      charCount: 14,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    const report = await provider.reconcileChunks([chunk])
    assert.equal(report.fullyConsistentChunkIds.has('chk-reg3-1'), false)
    assert.equal(report.chunksNeedingEmbedding.length, 0)
    assert.equal(report.chunksWithExistingVectors.length, 1)
    assert.equal(report.chunksWithExistingVectors[0]?.action, 'repair_d1')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 4: D1 persistence fails after earlier update -> restores previous D1 chunk row from snapshot', async () => {
  const originalFetch = globalThis.fetch
  let restoreQueryAttempted = false
  let currentMutation = 'mut-reg4'
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: currentMutation },
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        currentMutation = 'mut-reg4-upsert'
        return { ok: true, status: 200, json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-reg4-upsert' } }) } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [] }) } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        currentMutation = 'mut-reg4-del'
        return { ok: true, status: 200, json: async () => ({ success: true, result: { mutationId: 'mut-reg4-del' } }) } as unknown as Response
      }
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        // Step 0: Initial query for existing chunk IDs
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-pre-1' }] }],
            }),
          } as unknown as Response
        }
        // Document status query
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
        // Step 0: Full snapshot query of pre-existing row
        if (body.sql?.includes('SELECT chunk_id, document_id, source_id')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [
                {
                  results: [
                    {
                      chunk_id: 'chk-pre-1',
                      document_id: 'doc-1',
                      source_id: 'src-1',
                      source_title: 'Original Title',
                      section_title: 'Orig Section',
                      section_hierarchy_json: '["Root"]',
                      page_number: null,
                      topics_json: '["topic-1"]',
                      content: 'Original content',
                      content_hash: 'orig-hash',
                      token_count: 4,
                      char_count: 16,
                      embedding_model: '@cf/baai/bge-base-en-v1.5',
                      vector_dimensions: 768,
                      ingested_at: 1000,
                    },
                  ],
                },
              ],
            }),
          } as unknown as Response
        }
        // Simulate failure on D1 insert
        if (body.sql?.includes('INSERT INTO chunks')) {
          if (body.params?.[0] === 'chk-pre-1' && body.params?.[8] === 'Original content') {
            restoreQueryAttempted = true
            return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
          }
          return {
            ok: false,
            status: 500,
            text: async () => 'D1 transaction lock timeout',
          } as unknown as Response
        }
        if (body.sql?.includes('UPDATE documents')) {
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const updatedChunk = {
      chunkId: 'chk-pre-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'New Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Updated content',
      contentHash: 'new-hash',
      charCount: 15,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [updatedChunk], [new Array(768).fill(0.1)], ['chk-pre-1'])
    }, /D1 chunk persistence failed/i)

    assert.equal(restoreQueryAttempted, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 5: Compensation fails -> surfaces both original D1 error and compensation error explicitly', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-reg5-upsert' },
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-reg5-upsert' } }) } as unknown as Response
      }
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          return { ok: false, status: 500, text: async () => 'D1 Primary Disk Error' } as unknown as Response
        }
      }
      // Compensation fails on delete_by_ids!
      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        return { ok: false, status: 500, text: async () => 'Vectorize Internal Gateway Failure' } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const newChunk = {
      chunkId: 'chk-new-reg5',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Sample content',
      contentHash: 'hash-new',
      charCount: 14,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [newChunk], [new Array(768).fill(0.1)], ['chk-new-reg5'])
    }, (err: Error) => {
      assert.match(err.message, /D1 Primary Disk Error/i)
      assert.match(err.message, /compensation encountered errors/i)
      return true
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 6: Vectorize returns HTTP 200 with application-level error -> rejected with error message', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        // Cloudflare returns HTTP 200 but success: false
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: false,
            errors: [{ code: 10001, message: 'Index is currently mutating' }],
          }),
        } as unknown as Response
      }
      if (url.includes('/d1/database/test-d1/query')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg6-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-reg6',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [chunk], [new Array(768).fill(0.1)], ['chk-reg6-1'])
    }, /Index is currently mutating/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 7: Vectorize timeout with ambiguous outcome -> surfaces timeout error explicitly', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        const timeoutError = new Error('The operation was aborted due to timeout')
        timeoutError.name = 'TimeoutError'
        throw timeoutError
      }
      if (url.includes('/d1/database/test-d1/query')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg7-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-reg7',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [chunk], [new Array(768).fill(0.1)], ['chk-reg7-1'])
    }, /Vectorize upsert request timed out after 15000ms \(outcome ambiguous\)/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 8: Retry after interruption between Vectorize and D1 writes -> reconciles and completes', async () => {
  const originalFetch = globalThis.fetch
  let d1ChunkInsertExecuted = false
  let documentCompleted = false

  try {
    const existingVec = new Array(768).fill(0.7)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id, content_hash')) {
          // D1 does not have the chunk yet
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [{ ingestion_status: 'pending', chunk_count: 0 }] }] }) } as unknown as Response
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
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        // Vectorize already has the vector from prior interrupted write
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                id: 'chk-reg8-1',
                values: existingVec,
                metadata: {
                  sourceId: 'src-1',
                  documentId: 'doc-1',
                  sectionTitle: 'Title',
                  topics: 'topic-1',
                  charCount: 7,
                },
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-reg8-upsert' },
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { count: 1, mutationId: 'mut-reg8-upsert' } }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-reg8-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-reg8',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    // Reconciliation identifies that Vectorize has the vector but D1 is missing
    const report = await provider.reconcileChunks([chunk])
    assert.equal(report.chunksWithExistingVectors.length, 1)
    assert.equal(report.chunksWithExistingVectors[0]?.action, 'repair_d1')

    // Ingestion completes persistence without re-embedding
    await provider.saveChunks('doc-1', [chunk], [report.chunksWithExistingVectors[0]!.vector], ['chk-reg8-1'])
    assert.equal(d1ChunkInsertExecuted, true)
    assert.equal(documentCompleted, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 9: Retry after interruption during stale pruning -> reconciles and prunes remaining stale chunks', async () => {
  const originalFetch = globalThis.fetch
  let d1StaleDeleteExecuted = false
  let documentCompleted = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        // D1 still has the stale chunk that was not deleted before interruption!
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-valid-1' }, { chunk_id: 'chk-stale-9' }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ ingestion_status: 'pending', chunk_count: 0 }] }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes('DELETE FROM chunks WHERE chunk_id IN (?)')) {
          if (body.params?.[0] === 'chk-stale-9') {
            d1StaleDeleteExecuted = true
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              result: [{ results: [{ chunk_id: 'chk-stale-9' }], meta: { changes: 1 } }],
            }),
          } as unknown as Response
        }
        if (body.sql?.includes("ingestion_status = 'completed'")) {
          documentCompleted = true
          return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
        }
      }
      if (url.includes('/info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-reg9-del' },
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/delete_by_ids')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: { mutationId: 'mut-reg9-del' } }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    // Retry with only the valid chunk ID
    const result = await provider.saveChunks('doc-1', [], [], ['chk-valid-1'])
    assert.equal(result.staleChunksPruned, 1)
    assert.equal(d1StaleDeleteExecuted, true)
    assert.equal(documentCompleted, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.1 Reg 10: Baseline 16 chunks remain strictly unchanged and match canonical chunk bounds', () => {
  const verifiedChunks = getVerifiedCorpusChunks()
  assert.equal(verifiedChunks.length, 16)

  const expandedChunks = getExpandedCorpusChunks()
  assert.equal(expandedChunks.length, 40)

  // Verify that chunkDocument with CANONICAL_CHUNK_OPTIONS produces identical results
  const pipelineAllChunks: IngestionChunk[] = []
  for (const seed of ARCA_APPROVED_SEEDS) {
    const doc = parseSourceDocument(seed)
    const chunks = chunkDocument(doc, CANONICAL_CHUNK_OPTIONS)
    pipelineAllChunks.push(...chunks)
  }

  assert.equal(pipelineAllChunks.length, 40)

  for (let i = 0; i < 40; i++) {
    const exp = expandedChunks[i]
    const pipe = pipelineAllChunks[i]
    assert.equal(pipe?.chunkId, exp?.chunkId)
    assert.equal(pipe?.contentHash, exp?.contentHash)
    assert.equal(pipe?.content, exp?.content)
    assert.equal(pipe?.charCount, exp?.charCount)
    assert.equal(pipe?.sectionTitle, exp?.sectionTitle)
  }
})

// ============================================================================
// Phase 4.2.3 Regression Tests: Vectorize Mutation Safety & Reconciliation Hardening
// ============================================================================

test('Phase 4.2.3 Reg 1: getVectorizeRecordsByIds HTTP 429/500/503 throws and halts reconciliation instead of returning empty array', async () => {
  const originalFetch = globalThis.fetch
  try {
    for (const status of [429, 500, 503]) {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/get_by_ids')) {
          return {
            ok: false,
            status,
            text: async () => `Cloudflare Vectorize Gateway Outage ${status}`,
          } as unknown as Response
        }
        if (url.includes('/d1/database/test-d1/query')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
      }) as typeof fetch

      const provider = new CloudflareStorageProvider({
        accountId: 'test-acc',
        apiToken: 'test-tok',
        d1DatabaseId: 'test-d1',
        vectorizeIndexName: 'test-index',
      })

      const chunk = {
        chunkId: 'chk-err-1',
        documentId: 'doc-1',
        sourceId: 'src-1',
        sourceTitle: 'Title',
        sectionHierarchy: ['Root'],
        topics: ['topic-1'],
        content: 'Content',
        contentHash: 'hash-err-1',
        charCount: 7,
        tokenCount: 2,
        sequenceIndex: 0,
      }

      await assert.rejects(async () => {
        await provider.reconcileChunks([chunk])
      }, new RegExp(`Vectorize get_by_ids failed: rejected \\(HTTP ${status}\\)`, 'i'))
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 2: getVectorizeRecordsByIds throws on invalid JSON or explicit API error in envelope', async () => {
  const originalFetch = globalThis.fetch
  try {
    const chunk = {
      chunkId: 'chk-err-2',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-err-2',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    // Case A: Malformed JSON
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new Error('Unexpected token < in JSON at position 0')
        },
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.reconcileChunks([chunk])
    }, /Vectorize get_by_ids returned malformed JSON/i)

    // Case B: success: false with errors
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: false,
          errors: [{ code: 7001, message: 'Vector index rate limit reached' }],
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.reconcileChunks([chunk])
    }, /Vector index rate limit reached/i)

    // Case C: Missing result array
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: 'not-an-array',
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.reconcileChunks([chunk])
    }, /missing or non-array result/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 3: getVectorizeRecordsByIds validates vector record fields and non-numeric values', async () => {
  const originalFetch = globalThis.fetch
  try {
    const chunk = {
      chunkId: 'chk-err-3',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-err-3',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    // Record missing ID
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [{ values: [0.1, 0.2] }],
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.reconcileChunks([chunk])
    }, /missing valid id string/i)

    // Record with non-numeric or NaN values
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/')) {
        return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          result: [{ id: 'chk-err-3', values: ['invalid', NaN] }],
        }),
      } as unknown as Response
    }) as typeof fetch

    await assert.rejects(async () => {
      await provider.reconcileChunks([chunk])
    }, /invalid or non-numeric values/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 4: waitForMutation polls index info until processedUpToMutation confirms completion', async () => {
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
              name: 'test-index',
              processedUpToMutation: pollCount >= 3 ? 'mut-target-123' : 'mut-older-000',
              processedUpToDatetime: new Date(Date.now() - 1000).toISOString(),
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
      mutationPollIntervalMs: 5,
      mutationMaxWaitMs: 500,
    })

    await provider.waitForMutation('mut-target-123')
    assert.ok(pollCount >= 3, `Expected at least 3 polls, got ${pollCount}`)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 5: waitForMutation deadline exceeded throws explicit failure with last processed state', async () => {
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
              name: 'test-index',
              processedUpToMutation: 'mut-stuck-old',
              processedUpToDatetime: '2026-01-01T00:00:00Z',
            },
          }),
        } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
      mutationPollIntervalMs: 10,
      mutationMaxWaitMs: 50,
    })

    await assert.rejects(async () => {
      await provider.waitForMutation('mut-never-reaches')
    }, /Vectorize mutation 'mut-never-reaches' completion deadline exceeded/i)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 6: Existing-vector snapshot failure aborts persistence before any writes to Vectorize or D1', async () => {
  const originalFetch = globalThis.fetch
  let upsertCalled = false
  let d1InsertCalled = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        // D1 has existing chunk
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                results: [{ chunk_id: 'chk-snap-1' }],
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/get_by_ids')) {
        // Snapshot read fails with 500!
        return {
          ok: false,
          status: 500,
          text: async () => 'Vectorize snapshot read internal error',
        } as unknown as Response
      }
      if (url.includes('/vectorize/v2/indexes/test-index/upsert')) {
        upsertCalled = true
        return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
      }
      if (url.includes('INSERT INTO chunks')) {
        d1InsertCalled = true
        return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
    })

    const chunk = {
      chunkId: 'chk-snap-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Updated content',
      contentHash: 'hash-snap-new',
      charCount: 15,
      tokenCount: 4,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [chunk], [new Array(768).fill(0.1)], ['chk-snap-1'])
    }, /failed to snapshot pre-existing vectors for rollback safety/i)

    assert.equal(upsertCalled, false, 'Must NOT attempt Vectorize upsert if snapshot fails')
    assert.equal(d1InsertCalled, false, 'Must NOT attempt D1 write if snapshot fails')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 7: Stale pruning does not mark document completed if mutation verification fails', async () => {
  const originalFetch = globalThis.fetch
  let documentMarkedCompleted = false

  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/d1/database/test-d1/query')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: [
              {
                results: [{ chunk_id: 'chk-stale-old' }],
              },
            ],
          }),
        } as unknown as Response
      }
      if (url.includes('/delete_by_ids')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { mutationId: 'mut-del-stale' },
          }),
        } as unknown as Response
      }
      if (url.includes('/info')) {
        // Never reaches mut-del-stale
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: { processedUpToMutation: 'mut-other' },
          }),
        } as unknown as Response
      }
      if (url.includes("ingestion_status = 'completed'")) {
        documentMarkedCompleted = true
        return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
      mutationPollIntervalMs: 10,
      mutationMaxWaitMs: 40,
    })

    // Passing empty chunks with valid chunk ID 'chk-new-valid' forces 'chk-stale-old' into stale deletion
    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [], [], ['chk-new-valid'])
    }, /Post-commit stale chunk pruning failed/i)

    assert.equal(documentMarkedCompleted, false, 'Document must NOT be marked completed when stale pruning fails')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Phase 4.2.3 Reg 8: Compensation verifies rollback mutation completion before claiming compensation success', async () => {
  const originalFetch = globalThis.fetch
  let infoPollCount = 0

  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/upsert')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-upsert-1' } }),
        } as unknown as Response
      }
      if (url.includes('/delete_by_ids')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, result: { mutationId: 'mut-rollback-1' } }),
        } as unknown as Response
      }
      if (url.includes('/info')) {
        infoPollCount++
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            result: {
              processedUpToMutation: infoPollCount >= 2 ? 'mut-rollback-1' : 'mut-upsert-1',
            },
          }),
        } as unknown as Response
      }
      if (url.includes('/d1/database/test-d1/query')) {
        const body = JSON.parse(String(init?.body))
        if (body.sql?.includes('SELECT chunk_id FROM chunks')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('SELECT ingestion_status, chunk_count FROM documents')) {
          return { ok: true, status: 200, json: async () => ({ success: true, result: [{ results: [] }] }) } as unknown as Response
        }
        if (body.sql?.includes('INSERT INTO chunks')) {
          // D1 fails!
          return { ok: false, status: 500, text: async () => 'D1 transaction lock failure' } as unknown as Response
        }
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) } as unknown as Response
    }) as typeof fetch

    const provider = new CloudflareStorageProvider({
      accountId: 'test-acc',
      apiToken: 'test-tok',
      d1DatabaseId: 'test-d1',
      vectorizeIndexName: 'test-index',
      mutationPollIntervalMs: 5,
      mutationMaxWaitMs: 300,
    })

    const chunk = {
      chunkId: 'chk-comp-1',
      documentId: 'doc-1',
      sourceId: 'src-1',
      sourceTitle: 'Title',
      sectionHierarchy: ['Root'],
      topics: ['topic-1'],
      content: 'Content',
      contentHash: 'hash-comp-1',
      charCount: 7,
      tokenCount: 2,
      sequenceIndex: 0,
    }

    await assert.rejects(async () => {
      await provider.saveChunks('doc-1', [chunk], [new Array(768).fill(0.1)], ['chk-comp-1'])
    }, /compensated by rolling back newly created records/i)

    assert.ok(infoPollCount >= 2, 'Expected info endpoint to verify rollback mutation')
  } finally {
    globalThis.fetch = originalFetch
  }
})


