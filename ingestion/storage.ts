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
import { computeSha256 } from './parser.ts'
import {
  D1IngestionLeaseProvider,
  type IngestionLease,
  type IngestionLeaseManager,
  type IngestionLeaseProvider,
  LockLostError,
} from './lease.ts'
import type {
  ChunkReconciliationReport,
  IngestionChunk,
  StorageSaveResult,
  VectorizeRecord,
} from './types.ts'

export interface KnowledgeStorageProvider {
  checkDocumentHash(documentId: string): Promise<string | null>
  checkChunkHashes(hashes: readonly string[]): Promise<ReadonlySet<string>>
  reconcileChunks(chunks: readonly IngestionChunk[]): Promise<ChunkReconciliationReport>
  saveDocument(
    doc: DocumentMetadata,
    status?: 'pending' | 'completed' | 'failed'
  ): Promise<void>
  markDocumentCompleted(
    documentId: string,
    chunkCount: number,
    targetGeneration?: number
  ): Promise<void>
  markDocumentFailed(documentId: string): Promise<void>
  saveChunks(
    documentId: string,
    chunks: readonly IngestionChunk[],
    vectors: readonly (readonly number[])[],
    allDocumentChunkIds?: readonly string[]
  ): Promise<StorageSaveResult>
  pruneOrphanedChunks?(documentId?: string): Promise<{ prunedChunks: number }>
}

export class InvalidGenerationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidGenerationError'
  }
}

/**
 * Validates that generation is a strictly positive integer.
 * Fails closed on undefined, null, zero, negative, NaN, infinity, or non-integer values.
 */
export function validateGeneration(generation: unknown): number {
  if (
    typeof generation !== 'number' ||
    !Number.isSafeInteger(generation) ||
    generation <= 0
  ) {
    throw new InvalidGenerationError(
      `Invalid generation '${String(generation)}': generation must be a strictly positive integer.`
    )
  }
  return generation
}

const SAFE_VECTOR_ID_REGEX = /^[a-zA-Z0-9_.:-]+$/

function getUtf8ByteLength(str: string): number {
  return typeof Buffer !== 'undefined'
    ? Buffer.byteLength(str, 'utf8')
    : new TextEncoder().encode(str).length
}

/**
 * Constructs a deterministic, collision-resistant generation-isolated Vectorize vector ID.
 *
 * Derived from:
 * - Complete canonical chunkId
 * - Generation (must be a valid positive integer)
 * - Document identity (documentId), if provided, to ensure cross-document uniqueness
 *
 * Guarantees:
 * - Hard limit: <= 64 UTF-8 bytes (using byte length, not string length)
 * - Supported character set: [a-zA-Z0-9_.:-]
 * - Unsupported character safety: Identifiers containing non-supported characters or
 *   multibyte Unicode are safely hashed into compact format with sanitized prefix.
 * - Collision resistance: Full canonical chunk and document identities participate in
 *   SHA-256 digest when compact IDs are required. Truncating to 128 bits (32 hex characters)
 *   provides extremely high collision resistance (< 10^-20 probability under the birthday
 *   bound for realistic corpus sizes), rather than an absolute mathematical guarantee of zero collisions.
 * - Format isolation: Short and compact formats are structurally partitioned using '.h-'
 *   marker so short IDs cannot collide with compact hashed IDs.
 * - Deterministic across retries.
 * - Fails closed on invalid generations.
 */
export function buildVectorRecordId(
  chunkId: string,
  generation: number,
  documentId?: string
): string {
  validateGeneration(generation)

  if (!chunkId || typeof chunkId !== 'string') {
    throw new Error(`Invalid chunkId '${String(chunkId)}': chunkId must be a non-empty string.`)
  }

  if (documentId !== undefined) {
    if (typeof documentId !== 'string' || documentId.trim().length === 0) {
      throw new Error(`Invalid documentId '${String(documentId)}': documentId must be a non-empty string.`)
    }
  }

  const suffix = `:g${generation}`
  const suffixBytes = getUtf8ByteLength(suffix)
  const fullIdentity = documentId ? `${documentId}:${chunkId}` : chunkId
  const fullIdentityBytes = getUtf8ByteLength(fullIdentity)

  // Case A: Short format — complete identity + suffix fits within 64 UTF-8 bytes
  // and contains strictly supported Vectorize characters [a-zA-Z0-9_.:-].
  // To ensure short and compact formats cannot collide, any identity containing
  // the compact marker '.h-' is structurally partitioned into Case B.
  // Furthermore, if documentId or chunkId contains colons (which would make short format
  // delimiter parsing ambiguous), it is safely partitioned into Case B (compact hash).
  const isCompactSignature = fullIdentity.includes('.h-')
  const hasSafeChars = SAFE_VECTOR_ID_REGEX.test(fullIdentity)
  const hasColonInDocId = documentId ? documentId.includes(':') : false
  const hasColonInChunkId = chunkId.includes(':')

  if (
    hasSafeChars &&
    !isCompactSignature &&
    !hasColonInDocId &&
    !hasColonInChunkId &&
    fullIdentityBytes + suffixBytes <= 64
  ) {
    return `${fullIdentity}${suffix}`
  }

  // Case B: Compact format — compute cryptographic SHA-256 of the complete identity.
  // Full canonical document and chunk identity participates in digest calculation.
  // Truncating to 128 bits (32 hex characters) yields extremely high collision resistance
  // (< 10^-20 probability under the birthday bound for realistic corpus sizes).
  const hash = computeSha256(fullIdentity) // 64 hex characters
  // Reserve space for separator (3 bytes '.h-') + 32-char hex digest + suffix bytes
  const fixedLen = 3 + 32 + suffixBytes
  const maxPrefixLen = Math.max(0, 64 - fixedLen)

  // Sanitize prefix to strictly supported characters and clamp to maxPrefixLen.
  // Colons and dots are stripped to eliminate ambiguity with delimiters and the .h- marker.
  const safePrefix = chunkId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, maxPrefixLen)

  return `${safePrefix}.h-${hash.slice(0, 32)}${suffix}`
}

/**
 * Extracts the base chunkId from a potentially generation-suffixed Vectorize vector ID.
 * Returns legacy bare chunkIds unchanged.
 */
export function parseChunkIdFromVectorId(vectorId: string): string {
  const marker = ':g'
  const idx = vectorId.lastIndexOf(marker)
  if (idx !== -1 && idx > 0) {
    const suffix = vectorId.slice(idx + marker.length)
    if (/^[1-9]\d*$/.test(suffix)) {
      const gen = parseInt(suffix, 10)
      if (Number.isSafeInteger(gen) && gen > 0) {
        const stripped = vectorId.slice(0, idx)
        if (!stripped.includes('.h-')) {
          const firstColon = stripped.indexOf(':')
          const lastColon = stripped.lastIndexOf(':')
          if (firstColon !== -1 && firstColon === lastColon && firstColon > 0 && firstColon < stripped.length - 1) {
            return stripped.slice(firstColon + 1)
          }
        }
        return stripped
      }
    }
  }
  return vectorId
}

export interface StorageD1DatabaseBinding {
  prepare(query: string): StorageD1PreparedStatementBinding
}

export interface StorageD1PreparedStatementBinding {
  bind(...values: readonly unknown[]): StorageD1PreparedStatementBinding
  all<T = Record<string, unknown>>(): Promise<{
    readonly results?: readonly T[]
    readonly success?: boolean
    readonly error?: string
  }>
}

export interface StorageVectorizeBinding {
  query?(
    vector: readonly number[],
    options?: Record<string, unknown>
  ): Promise<unknown>
  describe?(): Promise<{
    readonly vectorCount?: number
    readonly vectorsCount?: number
    readonly dimensions?: number
    readonly processedUpToMutation?: string | number | null
    readonly processedUpToDatetime?: string | number | null
  }>
  upsert?(
    vectors: {
      id: string
      values: number[]
      metadata?: Record<string, string | number | boolean>
    }[]
  ): Promise<{
    readonly mutationId?: string
    readonly ids?: readonly string[]
    readonly count?: number
  }>
  getByIds?(
    ids: string[]
  ): Promise<
    readonly {
      readonly id: string
      readonly values?: readonly number[] | Float32Array | Float64Array
      readonly metadata?: Record<string, unknown>
    }[]
  >
  deleteByIds?(
    ids: string[]
  ): Promise<{
    readonly mutationId?: string
    readonly ids?: readonly string[]
    readonly count?: number
  }>
}

/**
 * Live Cloudflare Storage Provider (Native Edge Bindings or D1/Vectorize REST API).
 */
export type CloudflareStorageProviderOptions =
  | {
      readonly binding: StorageD1DatabaseBinding
      readonly vectorizeBinding: StorageVectorizeBinding
      readonly mutationPollIntervalMs?: number
      readonly mutationMaxWaitMs?: number
      readonly leaseManager?: IngestionLeaseManager
    }
  | {
      readonly accountId: string
      readonly apiToken: string
      readonly d1DatabaseId: string
      readonly vectorizeIndexName: string
      readonly mutationPollIntervalMs?: number
      readonly mutationMaxWaitMs?: number
      readonly leaseManager?: IngestionLeaseManager
    }

export class CloudflareStorageProvider implements KnowledgeStorageProvider {
  private readonly dbBinding?: StorageD1DatabaseBinding
  private readonly vectorizeBinding?: StorageVectorizeBinding
  private readonly accountId?: string
  private readonly apiToken?: string
  private readonly d1DatabaseId?: string
  private readonly vectorizeIndexName?: string
  private readonly mutationPollIntervalMs: number
  private readonly mutationMaxWaitMs: number
  private leaseManager?: IngestionLeaseManager

  constructor(options: CloudflareStorageProviderOptions) {
    if ('binding' in options) {
      this.dbBinding = options.binding
      this.vectorizeBinding = options.vectorizeBinding
    } else {
      this.accountId = options.accountId
      this.apiToken = options.apiToken
      this.d1DatabaseId = options.d1DatabaseId
      this.vectorizeIndexName = options.vectorizeIndexName
    }
    this.mutationPollIntervalMs = options.mutationPollIntervalMs ?? 500
    this.mutationMaxWaitMs = options.mutationMaxWaitMs ?? 30_000
    this.leaseManager = options.leaseManager
  }

  setLeaseManager(leaseManager: IngestionLeaseManager): void {
    this.leaseManager = leaseManager
  }

  createLeaseProvider(lockId = 'arca_ingestion_primary'): IngestionLeaseProvider {
    return new D1IngestionLeaseProvider({
      lockId,
      executeD1Query: (sql, params) => this.executeD1Query(sql, params),
    })
  }

  private assertLeaseOwnership(): void {
    if (this.leaseManager) {
      this.leaseManager.assertValid()
    }
  }

  private async assertRemoteLeaseOwnership(): Promise<void> {
    if (this.leaseManager) {
      await this.leaseManager.assertValidRemote()
    }
  }

  private getActiveLease(): IngestionLease | null {
    if (this.leaseManager) {
      this.leaseManager.assertValid()
      return this.leaseManager.getLease()
    }
    return null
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

  /**
   * Discovers canonical chunk IDs that are actively referenced by at least one
   * completed document generation in D1.
   */
  async getActiveCompletedChunkReferences(chunkIds: readonly string[]): Promise<Set<string>> {
    const activeRefs = new Set<string>()
    if (chunkIds.length === 0) return activeRefs

    const uniqueIds = [...new Set(chunkIds)]
    for (let i = 0; i < uniqueIds.length; i += 50) {
      const slice = uniqueIds.slice(i, i + 50)
      const placeholders = slice.map(() => '?').join(', ')
      const activeRows = await this.executeD1Query<{ readonly chunk_id: string }>(
        `SELECT DISTINCT c.chunk_id
         FROM chunks c
         JOIN documents d ON c.document_id = d.document_id
         WHERE c.chunk_id IN (${placeholders})
           AND d.ingestion_status = 'completed'
           AND c.generation = d.active_generation;`,
        slice
      )
      for (const r of activeRows) {
        activeRefs.add(r.chunk_id)
      }
    }
    return activeRefs
  }

  async reconcileChunks(chunks: readonly IngestionChunk[]): Promise<ChunkReconciliationReport> {
    if (chunks.length === 0) {
      return {
        fullyConsistentChunkIds: new Set(),
        chunksNeedingEmbedding: [],
        chunksWithExistingVectors: [],
      }
    }

    // Group chunks by documentId to ensure D1 lookups and candidate vector IDs are strictly scoped
    const chunksByDoc = new Map<string, IngestionChunk[]>()
    for (const chunk of chunks) {
      const list = chunksByDoc.get(chunk.documentId) ?? []
      list.push(chunk)
      chunksByDoc.set(chunk.documentId, list)
    }

    // 1. Fetch existing D1 chunk records in bounded slices of 50 per document
    interface D1ReconciliationRow {
      readonly chunk_id: string
      readonly document_id?: string
      readonly content_hash: string
      readonly section_title: string | null
      readonly topics_json: string | null
      readonly char_count: number
      readonly generation?: number
    }
    const d1RowMap = new Map<string, D1ReconciliationRow>()

    for (const [docId, docChunks] of chunksByDoc) {
      const chunkIds = docChunks.map((c) => c.chunkId)
      for (let i = 0; i < chunkIds.length; i += 50) {
        const slice = chunkIds.slice(i, i + 50)
        const placeholders = slice.map(() => '?').join(', ')
        const sql = `SELECT chunk_id, document_id, content_hash, section_title, topics_json, char_count, generation FROM chunks WHERE document_id = ? AND chunk_id IN (${placeholders});`
        const rows = await this.executeD1Query<D1ReconciliationRow>(sql, [docId, ...slice])
        for (const r of rows) {
          const effectiveDocId = r.document_id ?? docId
          d1RowMap.set(`${effectiveDocId}:${r.chunk_id}`, r)
          d1RowMap.set(r.chunk_id, r) // legacy fallback
        }
      }
    }

    // 2. Fetch existing Vectorize vector records in bounded slices of 100
    // Query candidate vector IDs (document-scoped generation IDs, bare generation IDs, and legacy bare chunk IDs)
    const candidateVectorIds = chunks.flatMap((chunk) => {
      const compositeKey = `${chunk.documentId}:${chunk.chunkId}`
      const d1Row = d1RowMap.get(compositeKey) ?? d1RowMap.get(chunk.chunkId)
      const gen = d1Row?.generation
      const ids: string[] = [chunk.chunkId]
      if (typeof gen === 'number' && Number.isInteger(gen) && gen > 0) {
        ids.push(buildVectorRecordId(chunk.chunkId, gen, chunk.documentId))
        ids.push(buildVectorRecordId(chunk.chunkId, gen))
      }
      return ids
    })
    const vectorRecordMap = new Map<string, VectorizeRecord>()
    const vectorRecords = await this.getVectorizeRecordsByIds(candidateVectorIds)
    for (const vr of vectorRecords) {
      const baseId = (vr.metadata?.chunkId as string) ?? parseChunkIdFromVectorId(vr.id)
      const docId = vr.metadata?.documentId as string | undefined
      if (docId) {
        vectorRecordMap.set(`${docId}:${baseId}`, vr)
      }
      vectorRecordMap.set(baseId, vr)
      vectorRecordMap.set(vr.id, vr)
    }

    // 3. Reconcile each chunk against both stores
    const fullyConsistentChunkIds = new Set<string>()
    const chunksNeedingEmbedding: IngestionChunk[] = []
    const chunksWithExistingVectors: Array<{
      chunk: IngestionChunk
      vector: readonly number[]
      action: 'repair_vector' | 'repair_d1' | 'repair_metadata'
    }> = []

    for (const chunk of chunks) {
      const compositeKey = `${chunk.documentId}:${chunk.chunkId}`
      const d1Row = d1RowMap.get(compositeKey) ?? d1RowMap.get(chunk.chunkId)
      const vectorRecord =
        vectorRecordMap.get(compositeKey) ??
        vectorRecordMap.get(chunk.chunkId)

      const hasValidVector = Boolean(
        vectorRecord &&
        Array.isArray(vectorRecord.values) &&
        vectorRecord.values.length === 768
      )

      const d1ContentMatches = Boolean(
        d1Row && d1Row.content_hash === chunk.contentHash
      )

      let d1MetadataMatches = false
      if (d1Row && d1ContentMatches) {
        const d1SectionTitle = d1Row.section_title ?? null
        const expectedSectionTitle = chunk.sectionTitle ?? null
        let d1Topics: string[] = []
        try {
          d1Topics = d1Row.topics_json ? JSON.parse(d1Row.topics_json) : []
        } catch {
          d1Topics = []
        }
        const topicsMatch =
          d1Topics.length === chunk.topics.length &&
          chunk.topics.every((t, idx) => d1Topics[idx] === t)

        d1MetadataMatches =
          d1SectionTitle === expectedSectionTitle &&
          d1Row.char_count === chunk.charCount &&
          topicsMatch
      }

      let vectorMetadataMatches = false
      if (hasValidVector && vectorRecord?.metadata) {
        const meta = vectorRecord.metadata
        const expectedTopicsStr = chunk.topics.join(',')
        vectorMetadataMatches =
          meta.sourceId === chunk.sourceId &&
          meta.documentId === chunk.documentId &&
          (meta.sectionTitle ?? '') === (chunk.sectionTitle ?? '') &&
          meta.topics === expectedTopicsStr &&
          Number(meta.charCount) === chunk.charCount
      }

      if (d1ContentMatches && d1MetadataMatches && hasValidVector && vectorMetadataMatches) {
        // Both stores are completely consistent
        fullyConsistentChunkIds.add(chunk.chunkId)
      } else if (hasValidVector) {
        // Vectorize already has the 768-dim vector! We can reuse it to repair D1 or Vectorize metadata without re-embedding
        const action: 'repair_d1' | 'repair_metadata' = !d1ContentMatches || !d1MetadataMatches
          ? 'repair_d1'
          : 'repair_metadata'
        chunksWithExistingVectors.push({
          chunk,
          vector: vectorRecord!.values,
          action,
        })
      } else {
        // Vectorize is missing the vector (or values invalid). Must generate fresh embedding!
        chunksNeedingEmbedding.push(chunk)
      }
    }

    return {
      fullyConsistentChunkIds,
      chunksNeedingEmbedding,
      chunksWithExistingVectors,
    }
  }

  async saveDocument(
    doc: DocumentMetadata,
    status: 'pending' | 'completed' | 'failed' = 'pending'
  ): Promise<void> {
    this.assertLeaseOwnership()
    const lease = this.getActiveLease()

    if (lease) {
      const now = Date.now()
      const sql = `
        INSERT INTO documents (
          document_id, source_id, title, canonical_url, publisher,
          source_type, topics_json, licensing_tier, content_hash,
          ingestion_status, chunk_count, ingested_at, active_generation
        )
        SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM ingestion_locks
          WHERE lock_id = ? AND owner_id = ? AND generation = ?
            AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
        )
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
          ingested_at = excluded.ingested_at,
          active_generation = CASE
            WHEN documents.ingestion_status = 'completed' THEN documents.active_generation
            ELSE excluded.active_generation
          END
        WHERE EXISTS (
          SELECT 1 FROM ingestion_locks
          WHERE lock_id = ? AND owner_id = ? AND generation = ?
            AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
        )
        RETURNING document_id;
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
        doc.ingestedAt ?? now,
        lease.generation,
        lease.lockId,
        lease.ownerId,
        lease.generation,
        now,
        lease.lockId,
        lease.ownerId,
        lease.generation,
        now,
      ]

      const rows = await this.executeD1Query<{ readonly document_id: string }>(sql, params)
      if (rows.length === 0) {
        throw new LockLostError(
          `saveDocument rejected: lease ownership check failed in D1 for lock '${lease.lockId}' (owner '${lease.ownerId}', generation ${lease.generation}). Stale worker mutation prevented.`
        )
      }
    } else {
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
  }

  async markDocumentCompleted(
    documentId: string,
    chunkCount: number,
    targetGeneration?: number
  ): Promise<void> {
    this.assertLeaseOwnership()
    const lease = this.getActiveLease()
    const genToSet = validateGeneration(targetGeneration ?? (lease ? lease.generation : 1))
    if (lease) {
      const now = Date.now()
      const sql = `
        UPDATE documents
        SET ingestion_status = 'completed',
            chunk_count = ?,
            active_generation = ?
        WHERE document_id = ?
          AND EXISTS (
            SELECT 1 FROM ingestion_locks
            WHERE lock_id = ? AND owner_id = ? AND generation = ?
              AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
          )
        RETURNING document_id;
      `
      const rows = await this.executeD1Query<{ readonly document_id: string }>(sql, [
        chunkCount,
        genToSet,
        documentId,
        lease.lockId,
        lease.ownerId,
        lease.generation,
        now,
      ])
      if (rows.length === 0) {
        throw new LockLostError(
          `markDocumentCompleted rejected: lease ownership check failed in D1 for lock '${lease.lockId}' (owner '${lease.ownerId}', generation ${lease.generation}). Stale worker mutation prevented.`
        )
      }
    } else {
      const sql = `UPDATE documents SET ingestion_status = 'completed', chunk_count = ?, active_generation = ? WHERE document_id = ? AND (active_generation IS NULL OR active_generation <= ?);`
      await this.executeD1Query(sql, [chunkCount, genToSet, documentId, genToSet])
    }
  }

  async markDocumentFailed(documentId: string): Promise<void> {
    this.assertLeaseOwnership()
    const lease = this.getActiveLease()
    if (lease) {
      const now = Date.now()
      const sql = `
        UPDATE documents
        SET ingestion_status = 'failed'
        WHERE document_id = ?
          AND EXISTS (
            SELECT 1 FROM ingestion_locks
            WHERE lock_id = ? AND owner_id = ? AND generation = ?
              AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
          )
        RETURNING document_id;
      `
      const rows = await this.executeD1Query<{ readonly document_id: string }>(sql, [
        documentId,
        lease.lockId,
        lease.ownerId,
        lease.generation,
        now,
      ])
      if (rows.length === 0) {
        throw new LockLostError(
          `markDocumentFailed rejected: lease ownership check failed in D1 for lock '${lease.lockId}' (owner '${lease.ownerId}', generation ${lease.generation}). Stale worker mutation prevented.`
        )
      }
    } else {
      const sql = `UPDATE documents SET ingestion_status = 'failed' WHERE document_id = ?;`
      await this.executeD1Query(sql, [documentId])
    }
  }

  async saveChunks(
    documentId: string,
    chunks: readonly IngestionChunk[],
    vectors: readonly (readonly number[])[],
    allDocumentChunkIds?: readonly string[]
  ): Promise<StorageSaveResult> {
    this.assertLeaseOwnership()
    const lease = this.getActiveLease()
    let currentGen = lease ? validateGeneration(lease.generation) : 1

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
    let previousActiveGeneration = 1
    if (wasPreviouslyCompleted) {
      try {
        const genRows = await this.executeD1Query<{ readonly active_generation?: number }>(
          'SELECT active_generation FROM documents WHERE document_id = ? LIMIT 1;',
          [documentId]
        )
        if (genRows[0]?.active_generation !== undefined) {
          previousActiveGeneration = genRows[0].active_generation
        }
      } catch {
        previousActiveGeneration = 1
      }
      if (!lease && typeof previousActiveGeneration === 'number' && Number.isSafeInteger(previousActiveGeneration) && previousActiveGeneration > 0) {
        if (previousActiveGeneration >= Number.MAX_SAFE_INTEGER) {
          throw new RangeError(
            `Cannot advance generation for document '${documentId}': active_generation ${previousActiveGeneration} reached MAX_SAFE_INTEGER.`
          )
        }
        currentGen = previousActiveGeneration + 1
      }
    }

    // Identify newly created chunks that did NOT exist before this run
    const newlyCreatedChunkIds = chunks
      .map((c) => c.chunkId)
      .filter((id) => !existingChunkIds.has(id))

    const preExistingChunkIds = chunks
      .map((c) => c.chunkId)
      .filter((id) => existingChunkIds.has(id))

    // Snapshot full D1 rows for pre-existing IDs so we can restore D1 state if an error occurs
    interface D1FullChunkRow {
      readonly chunk_id: string
      readonly document_id: string
      readonly source_id: string
      readonly source_title: string
      readonly section_title: string | null
      readonly section_hierarchy_json: string | null
      readonly page_number: number | null
      readonly topics_json: string | null
      readonly content: string
      readonly content_hash: string
      readonly token_count: number | null
      readonly char_count: number
      readonly embedding_model: string
      readonly vector_dimensions: number
      readonly ingested_at: number
    }
    const previousD1ChunkMap = new Map<string, D1FullChunkRow>()
    if (preExistingChunkIds.length > 0) {
      for (let i = 0; i < preExistingChunkIds.length; i += 50) {
        const slice = preExistingChunkIds.slice(i, i + 50)
        const placeholders = slice.map(() => '?').join(', ')
        try {
          const rows = await this.executeD1Query<D1FullChunkRow>(
            `SELECT chunk_id, document_id, source_id, source_title, section_title, section_hierarchy_json, page_number, topics_json, content, content_hash, token_count, char_count, embedding_model, vector_dimensions, ingested_at FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ?;`,
            [...slice, documentId]
          )
          for (const r of rows) {
            previousD1ChunkMap.set(r.chunk_id, r)
          }
        } catch (snapErr) {
          throw new Error(
            `Cannot proceed with chunk persistence: failed to snapshot pre-existing D1 chunk rows for rollback safety: ${snapErr instanceof Error ? snapErr.message : String(snapErr)}`
          )
        }
      }
    }

    // Snapshot existing vectors for pre-existing IDs so we can restore if an error occurs
    const previousVectors: VectorizeRecord[] = []
    if (preExistingChunkIds.length > 0) {
      try {
        const candidateVectorIds = preExistingChunkIds.flatMap((id) => {
          const oldRow = previousD1ChunkMap.get(id)
          const gen = oldRow && typeof (oldRow as any).generation === 'number' ? (oldRow as any).generation : undefined
          const docId = oldRow && typeof (oldRow as any).document_id === 'string' ? (oldRow as any).document_id : documentId
          const ids: string[] = [id]
          if (typeof gen === 'number' && Number.isInteger(gen) && gen > 0) {
            if (docId) {
              ids.push(buildVectorRecordId(id, gen, docId))
            }
            ids.push(buildVectorRecordId(id, gen))
          }
          return ids
        })
        const fetched = await this.getVectorizeRecordsByIds(candidateVectorIds)
        previousVectors.push(...fetched)
      } catch (getErr) {
        throw new Error(
          `Cannot proceed with chunk persistence: failed to snapshot pre-existing vectors for rollback safety: ${getErr instanceof Error ? getErr.message : String(getErr)}`
        )
      }
    }

    // Step 1: Write vector records to Vectorize (if any new or updated vectors to write)
    const vectorizeRecords: VectorizeRecord[] = chunks.map((chunk, idx) => {
      const vec = vectors[idx]
      if (!vec) throw new Error(`Missing vector at index ${idx}`)

      const vectorId = lease
        ? buildVectorRecordId(chunk.chunkId, currentGen, documentId)
        : chunk.chunkId

      return {
        id: vectorId,
        values: vec,
        metadata: {
          sourceId: chunk.sourceId,
          documentId: chunk.documentId,
          sectionTitle: chunk.sectionTitle ?? '',
          topics: chunk.topics.join(','),
          charCount: chunk.charCount,
          generation: currentGen,
          chunkId: chunk.chunkId,
        },
      }
    })

    let lastMutationId: string | undefined
    this.assertLeaseOwnership()
    const confirmedMutationIds: string[] = []

    if (vectorizeRecords.length > 0) {
      try {
        this.assertLeaseOwnership()
        const upsertRes = await this.upsertVectorizeRecords(vectorizeRecords)
        if (!upsertRes.mutationId) {
          throw new Error('Vectorize upsert succeeded without returning a mutationId')
        }
        lastMutationId = upsertRes.mutationId
        await this.waitForMutation(upsertRes.mutationId)
        confirmedMutationIds.push(upsertRes.mutationId)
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
    const d1ConditionalSql = `
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title,
        section_hierarchy_json, page_number, topics_json, content,
        content_hash, token_count, char_count, embedding_model,
        vector_dimensions, ingested_at, generation
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM ingestion_locks
        WHERE lock_id = ? AND owner_id = ? AND generation = ?
          AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
      )
      ON CONFLICT(document_id, chunk_id) DO UPDATE SET
        section_title = excluded.section_title,
        section_hierarchy_json = excluded.section_hierarchy_json,
        topics_json = excluded.topics_json,
        content = excluded.content,
        content_hash = excluded.content_hash,
        token_count = excluded.token_count,
        char_count = excluded.char_count,
        ingested_at = excluded.ingested_at,
        generation = excluded.generation
      WHERE EXISTS (
        SELECT 1 FROM ingestion_locks
        WHERE lock_id = ? AND owner_id = ? AND generation = ?
          AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
      )
      RETURNING chunk_id;
    `

    const d1UnconditionalSql = `
      INSERT INTO chunks (
        chunk_id, document_id, source_id, source_title, section_title,
        section_hierarchy_json, page_number, topics_json, content,
        content_hash, token_count, char_count, embedding_model,
        vector_dimensions, ingested_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(document_id, chunk_id) DO UPDATE SET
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
      this.assertLeaseOwnership()
      for (const chunk of chunks) {
        if (lease) {
          const nowMs = Date.now()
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
            lease.generation,
            lease.lockId,
            lease.ownerId,
            lease.generation,
            nowMs,
            lease.lockId,
            lease.ownerId,
            lease.generation,
            nowMs,
          ]
          const rows = await this.executeD1Query<{ readonly chunk_id: string }>(d1ConditionalSql, params)
          if (rows.length === 0) {
            throw new LockLostError(
              `saveChunks rejected: lease ownership check failed in D1 for lock '${lease.lockId}' (owner '${lease.ownerId}', generation ${lease.generation}). Stale worker mutation prevented.`
            )
          }
        } else {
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
          await this.executeD1Query(d1UnconditionalSql, params)
        }
      }
    } catch (d1Err) {
      if (d1Err instanceof LockLostError) {
        throw d1Err
      }
      // If lease ownership was lost, fail closed immediately without running compensation
      try {
        await this.assertRemoteLeaseOwnership()
      } catch (leaseErr) {
        throw new Error(
          `D1 chunk persistence failed (${d1Err instanceof Error ? d1Err.message : String(d1Err)}); compensation aborted because ingestion lease was lost: ${leaseErr instanceof Error ? leaseErr.message : String(leaseErr)}`
        )
      }

      const compensationErrors: string[] = []

      // SAFE COMPENSATION:
      // 1. Roll back newly created vector IDs that did not exist before this run
      // Check D1 to avoid deleting vector IDs that are currently active in any completed document!
      if (newlyCreatedChunkIds.length > 0) {
        try {
          await this.assertRemoteLeaseOwnership()
          let safeToDeleteChunkIds = newlyCreatedChunkIds
          try {
            const activeRefs = await this.getActiveCompletedChunkReferences(newlyCreatedChunkIds)
            safeToDeleteChunkIds = newlyCreatedChunkIds.filter((id) => !activeRefs.has(id))
          } catch {
            // If reference check fails, fall back to empty to prevent collateral deletion
            safeToDeleteChunkIds = []
          }

          if (safeToDeleteChunkIds.length > 0) {
            // In generation-isolated mode, target only this generation's vector ID (never touching newer or other generation vectors)
            const safeToDeleteVectorIds = lease
              ? safeToDeleteChunkIds.map((id) => buildVectorRecordId(id, currentGen, documentId))
              : safeToDeleteChunkIds
            const deleteRes = await this.deleteVectorizeRecords(safeToDeleteVectorIds)
            for (const mutId of deleteRes.mutationIds) {
              await this.waitForMutation(mutId)
              confirmedMutationIds.push(mutId)
            }
          }
        } catch (compensationErr) {
          const msg = `Vectorize rollback of new vectors failed: ${compensationErr instanceof Error ? compensationErr.message : String(compensationErr)}`
          console.error(msg)
          compensationErrors.push(msg)
        }

        try {
          await this.assertRemoteLeaseOwnership()
          const compLease = this.getActiveLease()
          const compNow = Date.now()
          // Batch deletion in slices of 50 to respect SQLite bound parameter limits
          for (let i = 0; i < newlyCreatedChunkIds.length; i += 50) {
            const slice = newlyCreatedChunkIds.slice(i, i + 50)
            const placeholders = slice.map(() => '?').join(', ')
            if (compLease) {
              await this.executeD1Query(
                `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ? AND EXISTS (SELECT 1 FROM ingestion_locks WHERE lock_id = ? AND owner_id = ? AND generation = ? AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?));`,
                [...slice, documentId, compLease.lockId, compLease.ownerId, compLease.generation, compNow]
              )
            } else {
              await this.executeD1Query(
                `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ?;`,
                [...slice, documentId]
              )
            }
          }
        } catch (d1CleanupErr) {
          const msg = `D1 cleanup for failed chunk insert failed: ${d1CleanupErr instanceof Error ? d1CleanupErr.message : String(d1CleanupErr)}`
          console.error(msg)
          compensationErrors.push(msg)
        }
      }

      // 2. Restore overwritten pre-existing D1 chunk rows from snapshot
      if (previousD1ChunkMap.size > 0) {
        try {
          await this.assertRemoteLeaseOwnership()
          for (const [, oldRow] of previousD1ChunkMap) {
            if (lease) {
              const nowMs = Date.now()
              const params = [
                oldRow.chunk_id,
                oldRow.document_id,
                oldRow.source_id,
                oldRow.source_title,
                oldRow.section_title,
                oldRow.section_hierarchy_json,
                oldRow.page_number,
                oldRow.topics_json,
                oldRow.content,
                oldRow.content_hash,
                oldRow.token_count,
                oldRow.char_count,
                oldRow.embedding_model,
                oldRow.vector_dimensions,
                oldRow.ingested_at,
                lease.generation,
                lease.lockId,
                lease.ownerId,
                lease.generation,
                nowMs,
                lease.lockId,
                lease.ownerId,
                lease.generation,
                nowMs,
              ]
              await this.executeD1Query(d1ConditionalSql, params)
            } else {
              const params = [
                oldRow.chunk_id,
                oldRow.document_id,
                oldRow.source_id,
                oldRow.source_title,
                oldRow.section_title,
                oldRow.section_hierarchy_json,
                oldRow.page_number,
                oldRow.topics_json,
                oldRow.content,
                oldRow.content_hash,
                oldRow.token_count,
                oldRow.char_count,
                oldRow.embedding_model,
                oldRow.vector_dimensions,
                oldRow.ingested_at,
              ]
              await this.executeD1Query(d1UnconditionalSql, params)
            }
          }
        } catch (restoreD1Err) {
          const msg = `D1 restoration of overwritten chunk rows failed: ${restoreD1Err instanceof Error ? restoreD1Err.message : String(restoreD1Err)}`
          console.error(msg)
          compensationErrors.push(msg)
        }
      }

      // 3. Restore overwritten pre-existing vectors to their exact previous embeddings!
      if (previousVectors.length > 0) {
        try {
          await this.assertRemoteLeaseOwnership()
          const restoreRes = await this.upsertVectorizeRecords(previousVectors)
          if (!restoreRes.mutationId) {
            throw new Error('Vectorize restoration upsert did not return a mutationId')
          }
          await this.waitForMutation(restoreRes.mutationId)
          confirmedMutationIds.push(restoreRes.mutationId)
        } catch (restoreErr) {
          const msg = `Vectorize restoration of overwritten vectors failed: ${restoreErr instanceof Error ? restoreErr.message : String(restoreErr)}`
          console.error(msg)
          compensationErrors.push(msg)
        }
      }

      // 4. Document status handling: preserve previous completed status and active_generation if already completed
      try {
        await this.assertRemoteLeaseOwnership()
        if (wasPreviouslyCompleted) {
          await this.markDocumentCompleted(documentId, previousChunkCount, previousActiveGeneration)
        } else {
          await this.markDocumentFailed(documentId)
        }
      } catch (statusErr) {
        const msg = `Document status recovery failed: ${statusErr instanceof Error ? statusErr.message : String(statusErr)}`
        console.error(msg)
        compensationErrors.push(msg)
      }

      const baseError = d1Err instanceof Error ? d1Err.message : String(d1Err)
      if (compensationErrors.length > 0) {
        throw new Error(
          `D1 chunk persistence failed (${baseError}); compensation encountered errors: ${compensationErrors.join('; ')}`
        )
      }

      throw new Error(
        `D1 chunk persistence failed; compensated by rolling back newly created records and restoring pre-existing state: ${baseError}`
      )
    }

    const validChunkIds = new Set(
      allDocumentChunkIds ??
      (chunks.length > 0 ? chunks.map((c) => c.chunkId) : [...existingChunkIds])
    )
    const validChunkIdsList = Array.from(validChunkIds)

    // Step 3: Align all valid document chunks (including deduplicated ones) to current generation
    this.assertLeaseOwnership()
    if (validChunkIdsList.length > 0) {
      if (lease) {
        const nowMs = Date.now()
        for (let i = 0; i < validChunkIdsList.length; i += 50) {
          const slice = validChunkIdsList.slice(i, i + 50)
          const placeholders = slice.map(() => '?').join(', ')
          const updateChunkGenSql = `
            UPDATE chunks
            SET generation = ?
            WHERE document_id = ?
              AND chunk_id IN (${placeholders})
              AND EXISTS (
                SELECT 1 FROM ingestion_locks
                WHERE lock_id = ? AND owner_id = ? AND generation = ?
                  AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)
              )
            RETURNING chunk_id;
          `
          const updatedRows = await this.executeD1Query<{ readonly chunk_id: string }>(
            updateChunkGenSql,
            [lease.generation, documentId, ...slice, lease.lockId, lease.ownerId, lease.generation, nowMs]
          )
          if (updatedRows.length === 0) {
            throw new LockLostError(
              `saveChunks rejected: lease ownership check failed in D1 during chunk generation update for lock '${lease.lockId}' (owner '${lease.ownerId}', generation ${lease.generation}). Stale worker mutation prevented.`
            )
          }
        }
      } else {
        for (let i = 0; i < validChunkIdsList.length; i += 50) {
          const slice = validChunkIdsList.slice(i, i + 50)
          const placeholders = slice.map(() => '?').join(', ')
          await this.executeD1Query(
            `UPDATE chunks SET generation = ? WHERE document_id = ? AND chunk_id IN (${placeholders});`,
            [currentGen, documentId, ...slice]
          )
        }
      }
    }

    let staleChunksPruned = 0
    const pruneStaleChunks = async (): Promise<void> => {
      const staleIds = [...existingChunkIds].filter((id) => !validChunkIds.has(id))
      if (staleIds.length === 0) return

      try {
        await this.assertRemoteLeaseOwnership()
        const pruneLease = this.getActiveLease()

        // 1. Perform D1 stale chunk deletion FIRST
        // Using RETURNING chunk_id, generation so D1 authoritatively reports which rows were deleted
        const deletedChunks: Array<{ readonly chunk_id: string; readonly generation?: number }> = []

        for (let i = 0; i < staleIds.length; i += 50) {
          const slice = staleIds.slice(i, i + 50)
          const placeholders = slice.map(() => '?').join(', ')
          if (pruneLease) {
            const nowMs = Date.now()
            const deleteSql = `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ? AND generation != ? AND generation != (SELECT COALESCE(active_generation, 0) FROM documents WHERE document_id = ?) AND EXISTS (SELECT 1 FROM ingestion_locks WHERE lock_id = ? AND owner_id = ? AND generation = ? AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)) RETURNING chunk_id, generation;`
            const rows = await this.executeD1Query<{ readonly chunk_id: string; readonly generation?: number }>(
              deleteSql,
              [
                ...slice,
                documentId,
                currentGen,
                documentId,
                pruneLease.lockId,
                pruneLease.ownerId,
                pruneLease.generation,
                nowMs,
              ]
            )
            deletedChunks.push(...rows)
          } else {
            const deleteSql = `DELETE FROM chunks WHERE chunk_id IN (${placeholders}) AND document_id = ? AND generation != ? AND generation != (SELECT COALESCE(active_generation, 0) FROM documents WHERE document_id = ?) RETURNING chunk_id, generation;`
            const rows = await this.executeD1Query<{ readonly chunk_id: string; readonly generation?: number }>(
              deleteSql,
              [...slice, documentId, currentGen, documentId]
            )
            deletedChunks.push(...rows)
          }
        }

        // Validate lease ownership independently of the affected-row count:
        // A lost, expired, or superseded lease must fail closed before any subsequent destructive Vectorize operation.
        if (pruneLease) {
          await this.assertRemoteLeaseOwnership()
        }

        staleChunksPruned += deletedChunks.length

        // 2. Authoritative Vector Deletion Eligibility Decision
        // Distinguish:
        // - Rows successfully deleted by this operation (in deletedChunks)
        // - Rows retained because they are active (queried from D1)
        // - Rows retained because ownership or generation validation failed
        // - Already-absent rows (not found in D1)
        const deletedChunkIdSet = new Set(deletedChunks.map((r) => r.chunk_id))
        const unreturnedIds = staleIds.filter((id) => !deletedChunkIdSet.has(id))

        const activeRetainedIds = new Set<string>()
        const alreadyAbsentIds = new Set<string>()

        if (unreturnedIds.length > 0) {
          for (let i = 0; i < unreturnedIds.length; i += 50) {
            const slice = unreturnedIds.slice(i, i + 50)
            const placeholders = slice.map(() => '?').join(', ')
            const checkSql = `SELECT c.chunk_id, c.generation, (SELECT active_generation FROM documents WHERE document_id = ?) AS active_generation, (SELECT ingestion_status FROM documents WHERE document_id = ?) AS ingestion_status FROM chunks c WHERE c.document_id = ? AND c.chunk_id IN (${placeholders});`
            const existingRows = await this.executeD1Query<{
              readonly chunk_id: string
              readonly generation: number
              readonly active_generation: number | null
              readonly ingestion_status: string | null
            }>(checkSql, [documentId, documentId, documentId, ...slice])

            const foundMap = new Map(existingRows.map((r) => [r.chunk_id, r]))

            for (const id of slice) {
              const row = foundMap.get(id)
              if (row) {
                const isActive =
                  row.ingestion_status === 'completed' &&
                  row.active_generation !== null &&
                  row.generation === row.active_generation
                const isCurrent = row.generation === currentGen

                if (isActive || isCurrent) {
                  // Retained because it is active in D1. Under NO circumstance delete its vector!
                  activeRetainedIds.add(id)
                } else {
                  // Retained because lease or ownership validation failed in D1 during DELETE
                  if (pruneLease) {
                    await this.assertRemoteLeaseOwnership()
                  }
                  // If we didn't throw, fail closed: do not authorize deletion
                  activeRetainedIds.add(id)
                }
              } else {
                alreadyAbsentIds.add(id)
              }
            }
          }
        }

        // Determine vector IDs to delete
        const generationVectorIds: string[] = []
        const bareChunkIdsToDelete: string[] = []

        // A. Vector IDs for chunks actually deleted by this operation:
        for (const r of deletedChunks) {
          const gen =
            typeof r.generation === 'number' && Number.isSafeInteger(r.generation) && r.generation > 0
              ? r.generation
              : typeof previousActiveGeneration === 'number' &&
                Number.isSafeInteger(previousActiveGeneration) &&
                previousActiveGeneration > 0
              ? previousActiveGeneration
              : currentGen > 1
              ? currentGen - 1
              : 1

          generationVectorIds.push(buildVectorRecordId(r.chunk_id, gen, documentId))
          bareChunkIdsToDelete.push(r.chunk_id)
        }

        // B. Chunks already absent from D1 prior to deletion (State 4):
        // An absent D1 row does not prove its Vectorize record is stale, and its authoritative
        // generation cannot be established from D1. Under Phase 4.2.6.14 Priority 3 ("Never
        // misinterpret missing D1 rows as proof of stale Vectorize data"), already-absent rows
        // are strictly PRESERVED in Vectorize rather than guessing a generation or authorizing
        // deletion. They remain harmlessly unhydrated because retrieval strictly requires
        // c.generation = d.active_generation in D1.

        // Bare legacy vector IDs: only delete if NO completed document actively references the canonical chunk ID
        let safeBareVectorIds: string[] = []
        if (bareChunkIdsToDelete.length > 0) {
          try {
            const activeRefs = await this.getActiveCompletedChunkReferences(bareChunkIdsToDelete)
            safeBareVectorIds = [...new Set(bareChunkIdsToDelete)].filter((id) => !activeRefs.has(id))
          } catch {
            // If reference lookup fails, fail closed: do not delete bare vector IDs
            safeBareVectorIds = []
          }
        }

        const staleVectorIds = [...new Set([...generationVectorIds, ...safeBareVectorIds])]

        // 3. Destructive Vectorize deletion only occurs after D1 deletion succeeds and lease ownership is verified
        if (staleVectorIds.length > 0) {
          this.assertLeaseOwnership()
          await this.assertRemoteLeaseOwnership()

          const deleteRes = await this.deleteVectorizeRecords(staleVectorIds)
          for (const mutId of deleteRes.mutationIds) {
            this.assertLeaseOwnership()
            await this.assertRemoteLeaseOwnership()
            await this.waitForMutation(mutId)
            this.assertLeaseOwnership()
            await this.assertRemoteLeaseOwnership()
            confirmedMutationIds.push(mutId)
          }
        }
      } catch (pruneErr) {
        if (pruneErr instanceof LockLostError) {
          throw pruneErr
        }
        const pruneMsg = `Post-commit stale chunk pruning failed: ${pruneErr instanceof Error ? pruneErr.message : String(pruneErr)}`
        console.error(pruneMsg)
        throw new Error(pruneMsg)
      }
    }

    if (wasPreviouslyCompleted) {
      // Step 4: For document replacements, conditionally publish new active generation FIRST
      // This guarantees that the previous generation remains available and searchable throughout
      // ingestion until the replacement is published to D1
      this.assertLeaseOwnership()
      const finalChunkCount = validChunkIds.size
      await this.markDocumentCompleted(documentId, finalChunkCount, lease ? lease.generation : currentGen)

      // Step 5: Post-publication old generation cleanup
      await pruneStaleChunks()
    } else {
      // Step 4: For initial document ingestion, prune any stale chunks BEFORE marking document completed
      await pruneStaleChunks()

      // Step 5: Mark document completed with final valid chunk count
      this.assertLeaseOwnership()
      const finalChunkCount = validChunkIds.size
      await this.markDocumentCompleted(documentId, finalChunkCount, lease ? lease.generation : currentGen)
    }

    return {
      d1Saved: chunks.length,
      vectorizeSaved: vectorizeRecords.length,
      d1Planned: chunks.length,
      vectorizePlanned: vectorizeRecords.length,
      staleChunksPruned,
      lastMutationId,
      confirmedMutationIds: confirmedMutationIds.length > 0 ? confirmedMutationIds : undefined,
    }
  }

  /**
   * Discovers and durably removes orphaned chunks and vectors whose generation
   * does not match their document's active_generation (e.g. after post-publication cleanup failures).
   */
  async pruneOrphanedChunks(documentId?: string): Promise<{ prunedChunks: number }> {
    this.assertLeaseOwnership()
    await this.assertRemoteLeaseOwnership()
    const lease = this.getActiveLease()
    if (lease) {
      validateGeneration(lease.generation)
    }

    interface OrphanRow {
      readonly chunk_id: string
      readonly document_id: string
      readonly generation: number
      readonly active_generation: number
    }

    const sql = documentId
      ? `SELECT c.chunk_id, c.document_id, c.generation, d.active_generation
         FROM chunks c
         INNER JOIN documents d ON c.document_id = d.document_id
         WHERE d.ingestion_status = 'completed'
           AND c.generation != d.active_generation
           AND c.document_id = ?
         LIMIT 500;`
      : `SELECT c.chunk_id, c.document_id, c.generation, d.active_generation
         FROM chunks c
         INNER JOIN documents d ON c.document_id = d.document_id
         WHERE d.ingestion_status = 'completed'
           AND c.generation != d.active_generation
         LIMIT 500;`

    const params = documentId ? [documentId] : []
    const orphans = await this.executeD1Query<OrphanRow>(sql, params)

    if (orphans.length === 0) {
      return { prunedChunks: 0 }
    }

    // 1. Delete orphaned chunk rows from D1 first, grouped by document_id to guarantee document isolation
    let prunedCount = 0
    const deletedOrphans: Array<{ readonly docId: string; readonly chunkId: string; readonly generation: number }> = []

    // Group orphans by document_id to ensure deletions are strictly scoped to the correct document
    const orphansByDoc = new Map<string, Array<{ chunk_id: string; generation: number }>>()
    for (const o of orphans) {
      const list = orphansByDoc.get(o.document_id) ?? []
      list.push({ chunk_id: o.chunk_id, generation: o.generation })
      orphansByDoc.set(o.document_id, list)
    }

    for (const [docId, docOrphans] of orphansByDoc) {
      const docChunkIds = docOrphans.map((o) => o.chunk_id)
      const orphanGenMap = new Map(docOrphans.map((o) => [o.chunk_id, o.generation]))

      for (let i = 0; i < docChunkIds.length; i += 50) {
        this.assertLeaseOwnership()
        await this.assertRemoteLeaseOwnership()
        const slice = docChunkIds.slice(i, i + 50)
        const placeholders = slice.map(() => '?').join(', ')
        if (lease) {
          const nowMs = Date.now()
          const deletedRows = await this.executeD1Query<{ readonly chunk_id: string; readonly generation?: number }>(
            `DELETE FROM chunks WHERE document_id = ? AND chunk_id IN (${placeholders}) AND generation != (SELECT active_generation FROM documents WHERE document_id = ?) AND EXISTS (SELECT 1 FROM ingestion_locks WHERE lock_id = ? AND owner_id = ? AND generation = ? AND (expires_at >= (unixepoch() * 1000) AND expires_at >= ?)) RETURNING chunk_id, generation;`,
            [docId, ...slice, docId, lease.lockId, lease.ownerId, lease.generation, nowMs]
          )
          await this.assertRemoteLeaseOwnership()
          prunedCount += deletedRows.length
          for (const r of deletedRows) {
            const gen = typeof r.generation === 'number' && Number.isSafeInteger(r.generation) && r.generation > 0
              ? r.generation
              : (orphanGenMap.get(r.chunk_id) ?? 1)
            deletedOrphans.push({ docId, chunkId: r.chunk_id, generation: gen })
          }
        } else {
          const deletedRows = await this.executeD1Query<{ readonly chunk_id: string; readonly generation?: number }>(
            `DELETE FROM chunks WHERE document_id = ? AND chunk_id IN (${placeholders}) AND generation != (SELECT active_generation FROM documents WHERE document_id = ?) RETURNING chunk_id, generation;`,
            [docId, ...slice, docId]
          )
          prunedCount += deletedRows.length
          for (const r of deletedRows) {
            const gen = typeof r.generation === 'number' && Number.isSafeInteger(r.generation) && r.generation > 0
              ? r.generation
              : (orphanGenMap.get(r.chunk_id) ?? 1)
            deletedOrphans.push({ docId, chunkId: r.chunk_id, generation: gen })
          }
        }
      }
    }

    // 2. Delete orphaned vectors from Vectorize (only for rows actually deleted from D1)
    const generationVectorIds: string[] = []
    const bareChunkIdsToCheck: string[] = []

    for (const o of deletedOrphans) {
      if (typeof o.generation === 'number' && Number.isSafeInteger(o.generation) && o.generation > 0) {
        generationVectorIds.push(buildVectorRecordId(o.chunkId, o.generation, o.docId))
      }
      bareChunkIdsToCheck.push(o.chunkId)
    }

    // Filter bare IDs against active D1 completed references to prevent collateral deletion
    let safeBareVectorIds: string[] = []
    if (bareChunkIdsToCheck.length > 0) {
      try {
        const activeRefs = await this.getActiveCompletedChunkReferences(bareChunkIdsToCheck)
        safeBareVectorIds = [...new Set(bareChunkIdsToCheck)].filter((id) => !activeRefs.has(id))
      } catch {
        safeBareVectorIds = []
      }
    }

    const vectorIdsToDelete = [...new Set([...generationVectorIds, ...safeBareVectorIds])]

    if (vectorIdsToDelete.length > 0) {
      this.assertLeaseOwnership()
      await this.assertRemoteLeaseOwnership()
      const deleteRes = await this.deleteVectorizeRecords(vectorIdsToDelete)
      this.assertLeaseOwnership()
      await this.assertRemoteLeaseOwnership()

      for (const mutId of deleteRes.mutationIds) {
        this.assertLeaseOwnership()
        await this.assertRemoteLeaseOwnership()
        await this.waitForMutation(mutId)
        this.assertLeaseOwnership()
        await this.assertRemoteLeaseOwnership()
      }
    }

    return { prunedChunks: prunedCount }
  }

  private async executeD1Query<T = unknown>(
    sql: string,
    params: readonly (string | number | null)[]
  ): Promise<readonly T[]> {
    if (this.dbBinding) {
      let result: {
        readonly results?: readonly T[]
        readonly success?: boolean
        readonly error?: string
      }
      try {
        const stmt = this.dbBinding.prepare(sql)
        const bound = params.length > 0 ? stmt.bind(...params) : stmt.bind()
        result = await bound.all<T>()
      } catch (err) {
        throw new Error(`D1 binding query failed: ${err instanceof Error ? err.message : String(err)}`)
      }

      if (!result || result.success === false || result.error) {
        throw new Error(`D1 binding query returned error: ${result?.error ?? 'Unknown error'}`)
      }

      return Array.isArray(result.results) ? result.results : []
    }

    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/d1/database/${this.d1DatabaseId}/query`

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sql, params }),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new Error('D1 query request timed out after 15000ms (outcome ambiguous).')
      }
      throw new Error(`D1 query network error: ${err instanceof Error ? err.message : String(err)}`)
    }

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(`D1 query failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`)
    }

    let data: {
      readonly success?: boolean
      readonly errors?: readonly { readonly message?: string; readonly code?: number }[]
      readonly result?: readonly { readonly results?: readonly T[] }[]
    }
    try {
      data = (await response.json()) as typeof data
    } catch (jsonErr) {
      throw new Error(
        `D1 query returned malformed JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
      )
    }

    if (data.success === false || (data.errors && data.errors.length > 0)) {
      const errDetails = data.errors?.map((e) => e.message ?? 'Unknown error').join(', ') ?? 'Unknown failure'
      throw new Error(`D1 query returned application error: ${errDetails}`)
    }

    return data.result?.[0]?.results ?? []
  }

  /**
   * Fetches operational info and synchronization state for the Vectorize index.
   * Tracks processedUpToMutation and processedUpToDatetime.
   */
  async getVectorizeIndexInfo(): Promise<{
    readonly name?: string
    readonly dimensions?: number
    readonly metric?: string
    readonly vectorCount?: number
    readonly processedUpToMutation?: string
    readonly processedUpToDatetime?: string
  }> {
    if (this.vectorizeBinding) {
      if (typeof this.vectorizeBinding.describe !== 'function') {
        throw new Error('Vectorize binding does not implement describe() for mutation verification.')
      }
      let info: Awaited<ReturnType<NonNullable<StorageVectorizeBinding['describe']>>>
      try {
        info = await this.vectorizeBinding.describe()
      } catch (err) {
        throw new Error(`Vectorize binding describe() failed: ${err instanceof Error ? err.message : String(err)}`)
      }
      if (!info || typeof info !== 'object') {
        throw new Error('Vectorize binding describe() returned invalid non-object response.')
      }
      return {
        dimensions: typeof info.dimensions === 'number' ? info.dimensions : undefined,
        vectorCount:
          typeof info.vectorCount === 'number'
            ? info.vectorCount
            : typeof info.vectorsCount === 'number'
            ? info.vectorsCount
            : undefined,
        processedUpToMutation:
          info.processedUpToMutation !== undefined && info.processedUpToMutation !== null
            ? String(info.processedUpToMutation)
            : undefined,
        processedUpToDatetime:
          info.processedUpToDatetime !== undefined && info.processedUpToDatetime !== null
            ? String(info.processedUpToDatetime)
            : undefined,
      }
    }

    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/info`

    let response: Response
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new Error('Vectorize index info request timed out after 15000ms.')
      }
      throw new Error(`Vectorize index info network error: ${err instanceof Error ? err.message : String(err)}`)
    }

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(
        `Vectorize index info failed (HTTP ${response.status}): ${errorText.slice(0, 200)}`
      )
    }

    let data: {
      readonly success?: boolean
      readonly errors?: readonly { readonly message?: string; readonly code?: number }[]
      readonly result?: {
        readonly name?: string
        readonly dimensions?: number
        readonly metric?: string
        readonly vectorCount?: number
        readonly processedUpToMutation?: string
        readonly processedUpToDatetime?: string
      }
    }
    try {
      data = (await response.json()) as typeof data
    } catch (jsonErr) {
      throw new Error(
        `Vectorize index info returned malformed JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
      )
    }

    if (data.success === false || (data.errors && data.errors.length > 0)) {
      const errDetails = data.errors?.map((e) => e.message ?? 'Unknown error').join(', ') ?? 'Unknown failure'
      throw new Error(`Vectorize index info returned application error: ${errDetails}`)
    }

    if (!data.result || typeof data.result !== 'object') {
      throw new Error('Vectorize index info returned invalid envelope: missing or non-object result')
    }

    return data.result
  }

  /**
   * Bounded polling loop verifying that an asynchronous Vectorize mutation has completed.
   *
   * Exact Completion Guarantee:
   * - In accordance with Phase 4.2.4 & 4.2.5, completion is confirmed EXCLUSIVELY when
   *   processedUpToMutation strictly equals mutationId.
   * - Timestamp heuristics (processedUpToDatetime > submittedAt) are strictly prohibited
   *   because they can falsely confirm incomplete or pending mutations under concurrent
   *   writes or local-server clock drift.
   * - Fails closed if mutationId is missing, empty, or malformed.
   * - Fails closed with an explicit error containing target ID and last observed watermark
   *   if the deadline is exceeded.
   */
  async waitForMutation(
    mutationId: string,
    options?: {
      readonly maxWaitMs?: number
      readonly pollIntervalMs?: number
      /** @deprecated Timestamps are no longer used for completion verification. Retained for diagnostics only. */
      readonly submittedAt?: number
    }
  ): Promise<void> {
    if (!mutationId || typeof mutationId !== 'string' || mutationId.trim().length === 0) {
      throw new Error(
        `Vectorize mutation ID is missing, empty, or malformed: '${String(mutationId)}'`
      )
    }

    const maxWaitMs = options?.maxWaitMs ?? this.mutationMaxWaitMs
    const pollIntervalMs = options?.pollIntervalMs ?? this.mutationPollIntervalMs
    const deadline = Date.now() + maxWaitMs

    let lastProcessedMutation: string | undefined
    let lastProcessedDatetime: string | undefined

    while (Date.now() <= deadline) {
      const info = await this.getVectorizeIndexInfo()
      lastProcessedMutation = info.processedUpToMutation
      lastProcessedDatetime = info.processedUpToDatetime

      if (info.processedUpToMutation === mutationId) {
        return
      }

      if (Date.now() + pollIntervalMs > deadline) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs))
    }

    throw new Error(
      `Vectorize mutation '${mutationId}' completion deadline exceeded (${maxWaitMs}ms). Last observed watermark: mutation='${lastProcessedMutation ?? 'none'}', datetime='${lastProcessedDatetime ?? 'none'}'`
    )
  }

  private async upsertVectorizeRecords(
    records: readonly VectorizeRecord[]
  ): Promise<{ readonly mutationId?: string; readonly count?: number }> {
    if (this.vectorizeBinding) {
      if (typeof this.vectorizeBinding.upsert !== 'function') {
        throw new Error('Vectorize binding does not implement upsert().')
      }
      const payload = records.map((r) => ({
        id: r.id,
        values: [...r.values],
        metadata: r.metadata ? { ...r.metadata } : undefined,
      }))
      let res: Awaited<ReturnType<NonNullable<StorageVectorizeBinding['upsert']>>>
      try {
        res = await this.vectorizeBinding.upsert(payload)
      } catch (err) {
        throw new Error(
          `Vectorize binding upsert failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (!res?.mutationId || typeof res.mutationId !== 'string' || res.mutationId.trim().length === 0) {
        throw new Error('Vectorize binding upsert did not return a valid mutationId')
      }
      return {
        mutationId: res.mutationId,
        count: typeof res.count === 'number' ? res.count : records.length,
      }
    }

    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/upsert`
    const ndjsonBody = records.map((r) => JSON.stringify(r)).join('\n') + '\n'

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiToken}`,
          'Content-Type': 'application/x-ndjson',
        },
        body: ndjsonBody,
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new Error('Vectorize upsert request timed out after 15000ms (outcome ambiguous).')
      }
      throw new Error(
        `Vectorize network error during upsert: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (!response.ok) {
      const errorText = await response.text()
      throw new Error(
        `Vectorize upsert failed: rejected (HTTP ${response.status}): ${errorText.slice(0, 200)}`
      )
    }

    let data: {
      readonly success?: boolean
      readonly errors?: readonly { readonly message?: string; readonly code?: number }[]
      readonly messages?: readonly string[]
      readonly result?: {
        readonly count?: number
        readonly mutationId?: string
      }
    }
    try {
      data = (await response.json()) as typeof data
    } catch (jsonErr) {
      throw new Error(
        `Vectorize upsert returned malformed JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
      )
    }

    if (data.success === false || (data.errors && data.errors.length > 0)) {
      const errDetails = data.errors?.map((e) => e.message ?? 'Unknown error').join(', ') ?? 'Unknown failure'
      throw new Error(`Vectorize upsert returned application-level error (HTTP 200): ${errDetails}`)
    }

    if (!data.result?.mutationId || typeof data.result.mutationId !== 'string' || data.result.mutationId.trim().length === 0) {
      throw new Error('Vectorize upsert did not return a valid mutationId in result envelope')
    }

    return {
      mutationId: data.result.mutationId,
      count: data.result?.count,
    }
  }

  private parseRawVectorizeRecord(raw: unknown): VectorizeRecord {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Vectorize get_by_ids returned invalid record: expected object')
    }
    const rec = raw as {
      readonly id?: unknown
      readonly values?: unknown
      readonly metadata?: unknown
    }
    if (typeof rec.id !== 'string' || !rec.id) {
      throw new Error('Vectorize get_by_ids returned record missing valid id string')
    }
    const numericValues = Array.isArray(rec.values)
      ? rec.values
      : ArrayBuffer.isView(rec.values)
      ? Array.from(rec.values as Float32Array | Float64Array)
      : null
    if (!numericValues || numericValues.some((v) => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new Error(`Vectorize get_by_ids returned record '${rec.id}' with invalid or non-numeric values`)
    }
    const metadata =
      rec.metadata && typeof rec.metadata === 'object' && !Array.isArray(rec.metadata)
        ? (rec.metadata as Record<string, unknown>)
        : undefined

    return {
      id: rec.id,
      values: numericValues,
      metadata: metadata as VectorizeRecord['metadata'],
    }
  }

  private async getVectorizeRecordsByIds(
    ids: readonly string[]
  ): Promise<readonly VectorizeRecord[]> {
    if (ids.length === 0) return []
    const results: VectorizeRecord[] = []

    // Fetch in empirical batches of 100 to respect URL and request payload bounds
    for (let i = 0; i < ids.length; i += 100) {
      const slice = ids.slice(i, i + 100)

      if (this.vectorizeBinding) {
        if (typeof this.vectorizeBinding.getByIds !== 'function') {
          throw new Error('Vectorize binding does not implement getByIds().')
        }
        let rawRecords: Awaited<ReturnType<NonNullable<StorageVectorizeBinding['getByIds']>>>
        try {
          rawRecords = await this.vectorizeBinding.getByIds([...slice])
        } catch (err) {
          throw new Error(
            `Vectorize binding getByIds failed: ${err instanceof Error ? err.message : String(err)}`
          )
        }
        if (!Array.isArray(rawRecords)) {
          throw new Error('Vectorize binding getByIds returned invalid non-array result')
        }
        for (const raw of rawRecords) {
          results.push(this.parseRawVectorizeRecord(raw))
        }
        continue
      }

      const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/get_by_ids`

      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ids: slice }),
          signal: AbortSignal.timeout(15_000),
        })
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new Error('Vectorize get_by_ids request timed out after 15000ms (outcome ambiguous).')
        }
        throw new Error(
          `Vectorize get_by_ids network error: ${err instanceof Error ? err.message : String(err)}`
        )
      }

      if (!response.ok) {
        const errorText = await response.text()
        throw new Error(
          `Vectorize get_by_ids failed: rejected (HTTP ${response.status}): ${errorText.slice(0, 200)}`
        )
      }

      let data: {
        readonly success?: boolean
        readonly errors?: readonly { readonly message?: string; readonly code?: number }[]
        readonly result?: readonly unknown[]
      }
      try {
        data = (await response.json()) as typeof data
      } catch (jsonErr) {
        throw new Error(
          `Vectorize get_by_ids returned malformed JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
        )
      }

      if (data.success === false || (data.errors && data.errors.length > 0)) {
        const errDetails = data.errors?.map((e) => e.message ?? 'Unknown error').join(', ') ?? 'Unknown failure'
        throw new Error(`Vectorize get_by_ids returned application error: ${errDetails}`)
      }

      if (!Array.isArray(data.result)) {
        throw new Error('Vectorize get_by_ids returned invalid envelope: missing or non-array result')
      }

      for (const raw of data.result) {
        results.push(this.parseRawVectorizeRecord(raw))
      }
    }

    return results
  }

  private async deleteVectorizeRecords(
    ids: readonly string[]
  ): Promise<{ readonly mutationIds: readonly string[] }> {
    if (ids.length === 0) return { mutationIds: [] }
    const mutationIds: string[] = []

    // Chunk in empirical batches of 100 to respect Vectorize API request bounds
    for (let i = 0; i < ids.length; i += 100) {
      const slice = ids.slice(i, i + 100)

      if (this.vectorizeBinding) {
        if (typeof this.vectorizeBinding.deleteByIds !== 'function') {
          throw new Error('Vectorize binding does not implement deleteByIds().')
        }
        let res: Awaited<ReturnType<NonNullable<StorageVectorizeBinding['deleteByIds']>>>
        try {
          res = await this.vectorizeBinding.deleteByIds([...slice])
        } catch (err) {
          throw new Error(
            `Vectorize binding deleteByIds failed: ${err instanceof Error ? err.message : String(err)}`
          )
        }
        if (!res?.mutationId || typeof res.mutationId !== 'string' || res.mutationId.trim().length === 0) {
          throw new Error('Vectorize binding deleteByIds did not return a valid mutationId')
        }
        mutationIds.push(res.mutationId)
        continue
      }

      const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/vectorize/v2/indexes/${this.vectorizeIndexName}/delete_by_ids`

      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ids: slice }),
          signal: AbortSignal.timeout(15_000),
        })
      } catch (err) {
        if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
          throw new Error('Vectorize delete_by_ids request timed out after 15000ms (outcome ambiguous).')
        }
        throw new Error(
          `Vectorize delete_by_ids network error: ${err instanceof Error ? err.message : String(err)}`
        )
      }

      if (!response.ok) {
        const errorText = await response.text()
        throw new Error(
          `Vectorize delete_by_ids rejected (HTTP ${response.status}): ${errorText.slice(0, 200)}`
        )
      }

      let data: {
        readonly success?: boolean
        readonly errors?: readonly { readonly message?: string; readonly code?: number }[]
        readonly result?: {
          readonly mutationId?: string
        }
      }
      try {
        data = (await response.json()) as typeof data
      } catch (jsonErr) {
        throw new Error(
          `Vectorize delete_by_ids returned malformed JSON: ${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`
        )
      }

      if (data.success === false || (data.errors && data.errors.length > 0)) {
        const errDetails = data.errors?.map((e) => e.message ?? 'Unknown error').join(', ') ?? 'Unknown failure'
        throw new Error(`Vectorize delete_by_ids returned application error: ${errDetails}`)
      }

      if (!data.result?.mutationId || typeof data.result.mutationId !== 'string' || data.result.mutationId.trim().length === 0) {
        throw new Error('Vectorize delete_by_ids did not return a valid mutationId in result envelope')
      }
      mutationIds.push(data.result.mutationId)
    }

    return { mutationIds }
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
  private leaseManager?: IngestionLeaseManager

  setLeaseManager(leaseManager: IngestionLeaseManager): void {
    this.leaseManager = leaseManager
  }

  private assertLeaseOwnership(): void {
    if (this.leaseManager) {
      this.leaseManager.assertValid()
    }
  }

  private async assertRemoteLeaseOwnership(): Promise<void> {
    if (this.leaseManager) {
      await this.leaseManager.assertValidRemote()
    }
  }

  private getActiveLease(): IngestionLease | null {
    if (this.leaseManager) {
      this.leaseManager.assertValid()
      return this.leaseManager.getLease()
    }
    return null
  }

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

  /**
   * Discovers canonical chunk IDs that are actively referenced by at least one
   * completed document generation in memory.
   */
  async getActiveCompletedChunkReferences(chunkIds: readonly string[]): Promise<Set<string>> {
    const activeRefs = new Set<string>()
    const targetSet = new Set(chunkIds)
    for (const chunk of this.savedChunks) {
      if (targetSet.has(chunk.chunkId) && this.documentStatuses.get(chunk.documentId) === 'completed') {
        activeRefs.add(chunk.chunkId)
      }
    }
    return activeRefs
  }

  async reconcileChunks(chunks: readonly IngestionChunk[]): Promise<ChunkReconciliationReport> {
    if (chunks.length === 0) {
      return {
        fullyConsistentChunkIds: new Set(),
        chunksNeedingEmbedding: [],
        chunksWithExistingVectors: [],
      }
    }

    const d1ChunkMap = new Map(this.savedChunks.map((c) => [`${c.documentId}:${c.chunkId}`, c]))
    const vectorMap = new Map<string, VectorizeRecord>()
    for (const v of this.savedVectorRecords) {
      const chunkIdKey = (v.metadata?.chunkId as string) ?? parseChunkIdFromVectorId(v.id)
      const docId = v.metadata?.documentId as string | undefined
      if (docId) {
        vectorMap.set(`${docId}:${chunkIdKey}`, v)
      }
      vectorMap.set(chunkIdKey, v)
      vectorMap.set(v.id, v)
    }

    const fullyConsistentChunkIds = new Set<string>()
    const chunksNeedingEmbedding: IngestionChunk[] = []
    const chunksWithExistingVectors: Array<{
      chunk: IngestionChunk
      vector: readonly number[]
      action: 'repair_vector' | 'repair_d1' | 'repair_metadata'
    }> = []

    for (const chunk of chunks) {
      const compositeKey = `${chunk.documentId}:${chunk.chunkId}`
      const d1Chunk = d1ChunkMap.get(compositeKey) ?? this.savedChunks.find((c) => c.chunkId === chunk.chunkId)
      const vectorRecord = vectorMap.get(compositeKey) ?? vectorMap.get(chunk.chunkId)

      const hasValidVector = Boolean(
        vectorRecord &&
        Array.isArray(vectorRecord.values) &&
        vectorRecord.values.length === 768
      )
      const d1ContentMatches = Boolean(
        d1Chunk && d1Chunk.contentHash === chunk.contentHash
      )

      let d1MetadataMatches = false
      if (d1Chunk && d1ContentMatches) {
        d1MetadataMatches =
          (d1Chunk.sectionTitle ?? null) === (chunk.sectionTitle ?? null) &&
          d1Chunk.charCount === chunk.charCount &&
          d1Chunk.topics.length === chunk.topics.length &&
          chunk.topics.every((t, i) => d1Chunk.topics[i] === t)
      }

      let vectorMetadataMatches = false
      if (hasValidVector && vectorRecord?.metadata) {
        const meta = vectorRecord.metadata
        vectorMetadataMatches =
          meta.sourceId === chunk.sourceId &&
          meta.documentId === chunk.documentId &&
          (meta.sectionTitle ?? '') === (chunk.sectionTitle ?? '') &&
          meta.topics === chunk.topics.join(',') &&
          Number(meta.charCount) === chunk.charCount
      }

      if (d1ContentMatches && d1MetadataMatches && hasValidVector && vectorMetadataMatches) {
        fullyConsistentChunkIds.add(chunk.chunkId)
      } else if (hasValidVector) {
        chunksWithExistingVectors.push({
          chunk,
          vector: vectorRecord!.values,
          action: !d1ContentMatches || !d1MetadataMatches ? 'repair_d1' : 'repair_metadata',
        })
      } else {
        chunksNeedingEmbedding.push(chunk)
      }
    }

    return {
      fullyConsistentChunkIds,
      chunksNeedingEmbedding,
      chunksWithExistingVectors,
    }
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

  async markDocumentCompleted(
    documentId: string,
    _chunkCount: number,
    _targetGeneration?: number
  ): Promise<void> {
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

      const existingChunkIdx = this.savedChunks.findIndex(
        (c) => c.chunkId === chunk.chunkId && c.documentId === chunk.documentId
      )
      if (existingChunkIdx !== -1) {
        this.savedChunks[existingChunkIdx] = chunk
      } else {
        this.savedChunks.push(chunk)
      }
      this.storedChunkHashes.add(chunk.contentHash)

      const lease = this.getActiveLease()
      const gen = lease ? validateGeneration(lease.generation) : 1
      const vectorRecordId = lease
        ? buildVectorRecordId(chunk.chunkId, gen, documentId)
        : chunk.chunkId

      const vectorRecord: VectorizeRecord = {
        id: vectorRecordId,
        values: vec,
        metadata: {
          sourceId: chunk.sourceId,
          documentId: chunk.documentId,
          sectionTitle: chunk.sectionTitle ?? '',
          topics: chunk.topics.join(','),
          charCount: chunk.charCount,
          generation: lease ? gen : 0,
          chunkId: chunk.chunkId,
        },
      }
      const existingVecIdx = this.savedVectorRecords.findIndex((v) => v.id === vectorRecordId)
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
        if (c && c.documentId === documentId && staleSet.has(c.chunkId)) {
          this.storedChunkHashes.delete(c.contentHash)
          this.savedChunks.splice(i, 1)
          staleChunksPruned++
        }
      }
      for (let i = this.savedVectorRecords.length - 1; i >= 0; i--) {
        const v = this.savedVectorRecords[i]
        const baseId = v ? parseChunkIdFromVectorId(v.id) : ''
        const matchesDoc = v?.metadata?.documentId === documentId || v?.id.startsWith(`${documentId}:`)
        if (v && matchesDoc && (staleSet.has(v.id) || staleSet.has(baseId))) {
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
      lastMutationId: 'dry-run-mutation-id',
      confirmedMutationIds: ['dry-run-mutation-id'],
    }
  }

  async pruneOrphanedChunks(documentId?: string): Promise<{ prunedChunks: number }> {
    let prunedChunks = 0
    for (let i = this.savedChunks.length - 1; i >= 0; i--) {
      const c = this.savedChunks[i]
      if (!c) continue
      if (documentId && c.documentId !== documentId) continue
      this.savedChunks.splice(i, 1)
      prunedChunks++
    }
    return { prunedChunks }
  }
}
