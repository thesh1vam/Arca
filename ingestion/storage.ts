/**
 * Arca Ingestion Storage Provider (Phase 4)
 *
 * Persists document and chunk records to Cloudflare D1 (relational metadata)
 * and Cloudflare Vectorize (vector index), connected by stable matching chunk_ids.
 *
 * Implements:
 * - Content-hash deduplication (skips re-embedding existing chunks)
 * - Atomic/idempotent upsert operations
 * - Vectorize NDJSON bulk payload formatting
 * - Explicit document ingestion status tracking ('pending' | 'completed' | 'failed')
 * - Stale chunk & vector pruning on document re-ingestion
 * - Compensation rollback on partial D1/Vectorize failure
 * - Dry-run storage provider for zero-cost local testing
 */

import type { DocumentMetadata } from '../knowledge/types.ts'
import type { IngestionChunk, StorageSaveResult, VectorizeRecord } from './types.ts'

export interface KnowledgeStorageProvider {
  checkDocumentHash(documentId: string): Promise<string | null>
  checkChunkHashes(hashes: readonly string[]): Promise<ReadonlySet<string>>
  saveDocument(
    doc: DocumentMetadata,
    status?: 'pending' | 'completed' | 'failed'
  ): Promise<void>
  markDocumentCompleted(documentId: string, chunkCount: number): Promise<void>
  markDocumentFailed(documentId: string): Promise<void>
  saveChunks(
    documentId: string,
    chunks: readonly IngestionChunk[],
    vectors: readonly (readonly number[])[],
    allDocumentChunkIds?: readonly string[]
  ): Promise<StorageSaveResult>
}

/**
 * Live Cloudflare Storage Provider (D1 REST API + Vectorize REST API).
 */
export class CloudflareStorageProvider implements KnowledgeStorageProvider {
  private readonly accountId: string
  private readonly apiToken: string
  private readonly d1DatabaseId: string
  private readonly vectorizeIndexName: string

  constructor(options: {
    readonly accountId: string
    readonly apiToken: string
    readonly d1DatabaseId: string
    readonly vectorizeIndexName: string
  }) {
    this.accountId = options.accountId
    this.apiToken = options.apiToken
    this.d1DatabaseId = options.d1DatabaseId
    this.vectorizeIndexName = options.vectorizeIndexName
  }

  async checkDocumentHash(documentId: string): Promise<string | null> {
    const sql = 'SELECT content_hash FROM documents WHERE document_id = ? LIMIT 1;'
    const result = await this.executeD1Query<{ readonly content_hash: string }>(sql, [documentId])
    return result[0]?.content_hash ?? null
  }

  async checkChunkHashes(hashes: readonly string[]): Promise<ReadonlySet<string>> {
    if (hashes.length === 0) return new Set()
    const found = new Set<string>()

    // Batch query in slices of 50 to respect SQLite bound parameter limits
    for (let i = 0; i < hashes.length; i += 50) {
      const slice = hashes.slice(i, i + 50)
      const placeholders = slice.map(() => '?').join(', ')
      const sql = `SELECT content_hash FROM chunks WHERE content_hash IN (${placeholders});`
      const rows = await this.executeD1Query<{ readonly content_hash: string }>(sql, slice)
      for (const r of rows) {
        found.add(r.content_hash)
      }
    }

    return found
  }

  async saveDocument(
    doc: DocumentMetadata,
    status: 'pending' | 'completed' | 'failed' = 'pending'
  ): Promise<void> {
    const sql = `
      INSERT INTO documents (
        document_id, source_id, title, canonical_url, publisher,
        source_type, topics_json, licensing_tier, content_hash,
        ingestion_status, chunk_count, ingested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id) DO UPDATE SET
        title = excluded.title,
        canonical_url = excluded.canonical_url,
        publisher = excluded.publisher,
        source_type = excluded.source_type,
        topics_json = excluded.topics_json,
        licensing_tier = excluded.licensing_tier,
        content_hash = excluded.content_hash,
        ingestion_status = CASE
          WHEN documents.ingestion_status = 'completed' THEN 'completed'
          ELSE excluded.ingestion_status
        END,
        chunk_count = CASE
          WHEN documents.ingestion_status = 'completed' THEN documents.chunk_count
          ELSE excluded.chunk_count
        END,
        ingested_at = excluded.ingested_at;
    `
    const params = [
      doc.documentId,
      doc.sourceId,
      doc.title,
      doc.canonicalUrl,
      doc.publisher,
      doc.sourceType,
      JSON.stringify(doc.topics),
      doc.licensingTier,
      doc.contentHash ?? '',
      status,
      0,
      doc.ingestedAt ?? Date.now(),
    ]

    await this.executeD1Query(sql, params)
  }

  async markDocumentCompleted(documentId: string, chunkCount: number): Promise<void> {
    const sql = `UPDATE documents SET ingestion_status = 'completed', chunk_count = ? WHERE document_id = ?;`
    await this.executeD1Query(sql, [chunkCount, documentId])
  }

  async markDocumentFailed(documentId: string): Promise<void> {
    const sql = `UPDATE documents SET ingestion_status = 'failed' WHERE document_id = ?;`
    await this.executeD1Query(sql, [documentId])
  }

  async saveChunks(
    documentId: string,
    chunks: readonly IngestionChunk[],
    vectors: readonly (readonly number[])[],
    allDocumentChunkIds?: readonly string[]
  ): Promise<StorageSaveResult> {
    if (chunks.length !== vectors.length) {
      throw new Error(
        `Chunk count (${chunks.length}) does not match vector count (${vectors.length}).`
      )
    }

    // Step 0: Inspect existing document and chunks state in D1 before making remote changes
    const existingRows = await this.executeD1Query<{ readonly chunk_id: string }>(
      'SELECT chunk_id FROM chunks WHERE document_id = ?;',
      [documentId]
    )
    const existingChunkIds = new Set(existingRows.map((r) => r.chunk_id))

    const existingDocRows = await this.executeD1Query<{
      readonly ingestion_status: string
      readonly chunk_count: number
    }>(
      'SELECT ingestion_status, chunk_count FROM documents WHERE document_id = ? LIMIT 1;',
      [documentId]
    )
    const wasPreviouslyCompleted = existingDocRows[0]?.ingestion_status === 'completed'
    const previousChunkCount = existingDocRows[0]?.chunk_count ?? 0

    // Identify newly created chunks that did NOT exist before this run
    const newlyCreatedChunkIds = chunks
      .map((c) => c.chunkId)
      .filter((id) => !existingChunkIds.has(id))

    const preExistingChunkIds = chunks
      .map((c) => c.chunkId)
      .filter((id) => existingChunkIds.has(id))

    // Snapshot existing vectors for pre-existing IDs so we can restore if an error occurs
    const previousVectors: VectorizeRecord[] = []
    if (preExistingChunkIds.length > 0) {
      try {
        const fetched = await this.getVectorizeRecordsByIds(preExistingChunkIds)
        previousVectors.push(...fetched)
      } catch (getErr) {
        console.warn('Could not snapshot existing vectors for recovery:', getErr)
      }
    }

    // Step 1: Write vector records to Vectorize (if any new or updated vectors to write)
    const vectorizeRecords: VectorizeRecord[] = chunks.map((chunk, idx) => {
      const vec = vectors[idx]
      if (!vec) throw new Error(`Missing vector at index ${idx}`)

      return {
        id: chunk.chunkId,
        values: vec,
        metadata: {
          sourceId: chunk.sourceId,
          documentId: chunk.documentId,
          sectionTitle: chunk.sectionTitle ?? '',
          topics: chunk.topics.join(','),
          charCount: chunk.charCount,
        },
      }
    })

    if (vectorizeRecords.length > 0) {
      try {
        await this.upsertVectorizeRecords(vectorizeRecords)
      } catch (vecErr) {
        if (!wasPreviouslyCompleted) {
          try {
            await this.markDocumentFailed(documentId)
          } catch {
            // Ignore status update failure on vector error
          }
        }
        throw vecErr
      }
    }

    // Step 2: Write chunk records to D1 with compensation on failure
    const d1Sql = `
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title,
        section_hierarchy_json, page_number, topics_json, content,
        content_hash, token_count, char_count, embedding_model,
        vector_dimensions, ingested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        section_title = excluded.section_title,
        section_hierarchy_json = excluded.section_hierarchy_json,
        topics_json = excluded.topics_json,
        content = excluded.content,
        content_hash = excluded.content_hash,
        token_count = excluded.token_count,
        char_count = excluded.char_count,
        ingested_at = excluded.ingested_at;
    `

    const now = Date.now()
    try {
      for (const chunk of chunks) {
        const params = [
          chunk.chunkId,
          chunk.documentId,
          chunk.sourceId,
          chunk.sourceTitle,
          chunk.sectionTitle ?? null,
          JSON.stringify(chunk.sectionHierarchy),
          null,
          JSON.stringify(chunk.topics),
          chunk.content,
          chunk.contentHash,
          chunk.tokenCount,
          chunk.charCount,
          '@cf/baai/bge-base-en-v1.5',
          768,
          now,
        ]
        await this.executeD1Query(d1Sql, params)
      }
    } catch (d1Err) {
      // SAFE COMPENSATION:
      // 1. Roll back newly created vector IDs that did not exist before this run
      if (newlyCreatedChunkIds.length > 0) {
        try {
          await this.deleteVectorizeRecords(newlyCreatedChunkIds)
        } catch (compensationErr) {
          console.error('Vectorize compensating rollback failed:', compensationErr)
        }

        try {
          // Batch deletion in slices of 50 to respect SQLite bound parameter limits
          for (let i = 0; i < newlyCreatedChunkIds.length; i += 50) {
            const slice = newlyCreatedChunkIds.slice(i, i + 50)
            const placeholders = slice.map(() => '?').join(', ')
            await this.executeD1Query(
              `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ?;`,
              [...slice, documentId]
            )
          }
        } catch (d1CleanupErr) {
          console.error('D1 cleanup for failed chunk insert failed:', d1CleanupErr)
        }
      }

      // 2. Restore overwritten pre-existing vectors to their exact previous embeddings!
      if (previousVectors.length > 0) {
        try {
          await this.upsertVectorizeRecords(previousVectors)
        } catch (restoreErr) {
          console.error('Vectorize restoration of overwritten vectors failed:', restoreErr)
        }
      }

      // 3. Document status handling: preserve previous completed status if already completed
      if (wasPreviouslyCompleted) {
        await this.markDocumentCompleted(documentId, previousChunkCount)
      } else {
        await this.markDocumentFailed(documentId)
      }

      throw new Error(
        `D1 chunk persistence failed; compensated by rolling back only newly created records: ${
          d1Err instanceof Error ? d1Err.message : String(d1Err)
        }`
      )
    }

    // Step 3: POST-COMMIT STALE PRUNING
    // Stale chunks are pruned ONLY AFTER new writes have successfully committed to both Vectorize and D1!
    const validChunkIds = new Set(
      allDocumentChunkIds ??
        (chunks.length > 0 ? chunks.map((c) => c.chunkId) : [...existingChunkIds])
    )
    const staleIds = [...existingChunkIds].filter((id) => !validChunkIds.has(id))
    let staleChunksPruned = 0

    if (staleIds.length > 0) {
      try {
        await this.deleteVectorizeRecords(staleIds)
        for (let i = 0; i < staleIds.length; i += 50) {
          const slice = staleIds.slice(i, i + 50)
          const placeholders = slice.map(() => '?').join(', ')
          await this.executeD1Query(
            `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ?;`,
            [...slice, documentId]
          )
        }
        staleChunksPruned = staleIds.length
      } catch (pruneErr) {
        console.warn('Post-commit stale chunk pruning encountered notice:', pruneErr)
      }
    }

    // Step 4: Mark document completed with final valid chunk count
    const finalChunkCount = validChunkIds.size
    await this.markDocumentCompleted(documentId, finalChunkCount)

    return {
      d1Saved: chunks.length,
      vectorizeSaved: vectorizeRecords.length,
      d1Planned: chunks.length,
      vectorizePlanned: vectorizeRecords.length,
      staleChunksPruned,
    }
  }

  private async executeD1Query<T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ): Promise<readonly T[]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/d1/database/${this.d1DatabaseId}/query`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`D1 query failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`)
    }

    const data = (await response.json()) as {
      readonly result?: readonly { readonly results?: readonly T[] }[]
    }

    return data.result?.[0]?.results ?? []
  }

  private async upsertVectorizeRecords(records: readonly VectorizeRecord[]): Promise<void> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/upsert`
    const ndjsonBody = records.map((r) => JSON.stringify(r)).join('\n') + '\n'

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/x-ndjson',
      },
      body: ndjsonBody,
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(
        `Vectorize upsert failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`
      )
    }
  }

  private async getVectorizeRecordsByIds(
    ids: readonly string[]
  ): Promise<readonly VectorizeRecord[]> {
    if (ids.length === 0) return []
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/get_by_ids`

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ids }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      return []
    }

    const data = (await response.json()) as {
      readonly result?: readonly VectorizeRecord[]
    }
    return data.result ?? []
  }

  private async deleteVectorizeRecords(ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return

    // Chunk in batches of 100 to respect Vectorize API request bounds
    for (let i = 0; i < ids.length; i += 100) {
      const slice = ids.slice(i, i + 100)
      const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/delete_by_ids`

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ids: slice }),
        signal: AbortSignal.timeout(15_000),
      })

      if (!response.ok) {
        const errorText = await response.text()
        throw new Error(
          `Vectorize delete_by_ids failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`
        )
      }
    }
  }
}

/**
 * Dry-Run Storage Provider for offline validation and unit tests.
 * Performs in-memory deduplication and records planned/simulated counts without network operations.
 */
export class DryRunStorageProvider implements KnowledgeStorageProvider {
  private readonly storedDocumentHashes = new Map<string, string>()
  private readonly storedChunkHashes = new Set<string>()
  readonly savedDocuments: DocumentMetadata[] = []
  readonly savedChunks: IngestionChunk[] = []
  readonly savedVectorRecords: VectorizeRecord[] = []
  readonly documentStatuses = new Map<string, 'pending' | 'completed' | 'failed'>()

  async checkDocumentHash(documentId: string): Promise<string | null> {
    return this.storedDocumentHashes.get(documentId) ?? null
  }

  async checkChunkHashes(hashes: readonly string[]): Promise<ReadonlySet<string>> {
    const found = new Set<string>()
    for (const h of hashes) {
      if (this.storedChunkHashes.has(h)) {
        found.add(h)
      }
    }
    return found
  }

  async saveDocument(
    doc: DocumentMetadata,
    status: 'pending' | 'completed' | 'failed' = 'pending'
  ): Promise<void> {
    const existingStatus = this.documentStatuses.get(doc.documentId)
    const effectiveStatus = existingStatus === 'completed' ? 'completed' : status
    this.savedDocuments.push(doc)
    this.documentStatuses.set(doc.documentId, effectiveStatus)
    if (doc.contentHash) {
      this.storedDocumentHashes.set(doc.documentId, doc.contentHash)
    }
  }

  async markDocumentCompleted(documentId: string, _chunkCount: number): Promise<void> {
    this.documentStatuses.set(documentId, 'completed')
  }

  async markDocumentFailed(documentId: string): Promise<void> {
    this.documentStatuses.set(documentId, 'failed')
  }

  async saveChunks(
    documentId: string,
    chunks: readonly IngestionChunk[],
    vectors: readonly (readonly number[])[],
    allDocumentChunkIds?: readonly string[]
  ): Promise<StorageSaveResult> {
    if (chunks.length !== vectors.length) {
      throw new Error(
        `Chunk count (${chunks.length}) does not match vector count (${vectors.length}).`
      )
    }

    const existingForDoc = this.savedChunks.filter((c) => c.documentId === documentId)
    const existingChunkIds = new Set(existingForDoc.map((c) => c.chunkId))

    // Upsert chunks and vectors in memory
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]
      const vec = vectors[i]
      if (!chunk || !vec) continue

      const existingChunkIdx = this.savedChunks.findIndex((c) => c.chunkId === chunk.chunkId)
      if (existingChunkIdx !== -1) {
        this.savedChunks[existingChunkIdx] = chunk
      } else {
        this.savedChunks.push(chunk)
      }
      this.storedChunkHashes.add(chunk.contentHash)

      const vectorRecord: VectorizeRecord = {
        id: chunk.chunkId,
        values: vec,
        metadata: {
          sourceId: chunk.sourceId,
          documentId: chunk.documentId,
          sectionTitle: chunk.sectionTitle ?? '',
          topics: chunk.topics.join(','),
          charCount: chunk.charCount,
        },
      }
      const existingVecIdx = this.savedVectorRecords.findIndex((v) => v.id === chunk.chunkId)
      if (existingVecIdx !== -1) {
        this.savedVectorRecords[existingVecIdx] = vectorRecord
      } else {
        this.savedVectorRecords.push(vectorRecord)
      }
    }

    // Post-commit stale chunk pruning: only prune after upserting new chunks
    const validChunkIds = new Set(
      allDocumentChunkIds ??
        (chunks.length > 0 ? chunks.map((c) => c.chunkId) : [...existingChunkIds])
    )
    const staleIds = [...existingChunkIds].filter((id) => !validChunkIds.has(id))
    let staleChunksPruned = 0

    if (staleIds.length > 0) {
      const staleSet = new Set(staleIds)
      for (let i = this.savedChunks.length - 1; i >= 0; i--) {
        const c = this.savedChunks[i]
        if (c && staleSet.has(c.chunkId)) {
          this.storedChunkHashes.delete(c.contentHash)
          this.savedChunks.splice(i, 1)
          staleChunksPruned++
        }
      }
      for (let i = this.savedVectorRecords.length - 1; i >= 0; i--) {
        const v = this.savedVectorRecords[i]
        if (v && staleSet.has(v.id)) {
          this.savedVectorRecords.splice(i, 1)
        }
      }
    }

    this.documentStatuses.set(documentId, 'completed')

    // In dry run, actual writes are 0, while planned writes are recorded
    return {
      d1Saved: 0,
      vectorizeSaved: 0,
      d1Planned: chunks.length,
      vectorizePlanned: chunks.length,
      staleChunksPruned,
    }
  }
}
