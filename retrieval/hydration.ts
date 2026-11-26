/**
 * Arca D1 Chunk Hydration Providers (Phase 5)
 *
 * Enriches raw vector search IDs with full text content and relational metadata
 * from Cloudflare D1 (SQLite):
 * - Preserves exact vector similarity ranking order
 * - Gracefully handles missing, stale, or deleted chunks without crashing or inventing text
 * - Uses parameterized queries with bounded IN lists
 * - Supports both live Cloudflare D1 and in-memory mock implementations
 */

import type { CitationSourceType } from '../domain/citation.ts'
import { HydrationError } from './types.ts'
import type {
  ChunkHydrationProvider,
  HydratedChunk,
  VectorSearchMatch,
} from './types.ts'

interface D1RawRow {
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
  readonly generation?: number
  readonly document_title: string
  readonly canonical_url: string
  readonly publisher: string
  readonly source_type: string
  readonly licensing_tier: string
}

export interface D1DatabaseBinding {
  prepare(query: string): D1PreparedStatementBinding
}

export interface D1PreparedStatementBinding {
  bind(...values: readonly unknown[]): D1PreparedStatementBinding
  all<T = Record<string, unknown>>(): Promise<{
    readonly results?: readonly T[]
    readonly success?: boolean
    readonly error?: string
  }>
}

export type CloudflareD1HydrationConfig =
  | {
    readonly binding: D1DatabaseBinding
  }
  | {
    readonly accountId: string
    readonly apiToken: string
    readonly d1DatabaseId: string
  }

/**
 * Parses vector record ID into constituent parts: chunkId, optional documentId, and optional generation.
 * Handles:
 * - Generation-isolated short IDs: "docId:chunkId:g2" -> { chunkId: "chunkId", documentId: "docId", generation: 2 }
 * - Compact hashed IDs: "prefix.h-hash:g2" -> { chunkId: "prefix.h-hash", generation: 2 }
 * - Bare legacy IDs: "chk-1" -> { chunkId: "chk-1" }
 */
export function parseVectorRecordId(vectorId: string): {
  readonly chunkId: string
  readonly documentId?: string
  readonly generation?: number
  readonly isMalformed?: boolean
} {
  const marker = ':g'
  const idx = vectorId.lastIndexOf(marker)
  if (idx !== -1 && idx > 0) {
    const suffix = vectorId.slice(idx + marker.length)
    const stripped = vectorId.slice(0, idx)
    let docId: string | undefined
    let chunkId = stripped

    if (!stripped.includes('.h-')) {
      const firstColon = stripped.indexOf(':')
      const lastColon = stripped.lastIndexOf(':')
      if (firstColon !== -1) {
        if (firstColon !== lastColon) {
          // Multiple colons in stripped short identity: ambiguous/malformed
          return { chunkId: vectorId, isMalformed: true }
        }
        if (firstColon === 0 || firstColon === stripped.length - 1) {
          // Leading or trailing colon: malformed
          return { chunkId: vectorId, isMalformed: true }
        }
        docId = stripped.slice(0, firstColon)
        chunkId = stripped.slice(firstColon + 1)
      }
    }

    // A valid generation suffix must be a strictly positive safe integer: >= 1 (e.g. :g1, :g2, :g10).
    // Invalid, zero, negative, float, unsafe, or malformed suffixes (:g0, :g-1, :g1.5, :gabc, :g999999999999999999999) are flagged as malformed.
    if (/^[1-9]\d*$/.test(suffix)) {
      const gen = parseInt(suffix, 10)
      if (Number.isSafeInteger(gen) && gen > 0) {
        return { chunkId, documentId: docId, generation: gen }
      }
    }
    return { chunkId, documentId: docId, isMalformed: true }
  }
  return { chunkId: vectorId }
}

/**
 * Extracts the base chunk ID from a Vectorize vector ID.
 * Supports both generation-isolated vector IDs (e.g. "doc:chk-1:g2" -> "chk-1")
 * and legacy bare chunk IDs (e.g. "chk-1" -> "chk-1").
 */
export function parseChunkIdFromVectorId(vectorId: string): string {
  return parseVectorRecordId(vectorId).chunkId
}

/**
 * Cloudflare D1 Chunk Hydration Provider.
 * Supports both native Cloudflare Worker bindings (env.DB) and REST API credentials.
 */
export class D1ChunkHydrationProvider implements ChunkHydrationProvider {
  private readonly config: CloudflareD1HydrationConfig

  constructor(config: CloudflareD1HydrationConfig) {
    if ('binding' in config) {
      if (!config.binding) {
        throw new HydrationError('Invalid Cloudflare D1 binding provided.')
      }
      this.config = config
    } else {
      if (!config.accountId || !config.apiToken || !config.d1DatabaseId) {
        throw new HydrationError(
          'Missing required Cloudflare D1 credentials (accountId, apiToken, d1DatabaseId).'
        )
      }
      this.config = config
    }
  }

  async hydrateChunks(
    matches: readonly VectorSearchMatch[]
  ): Promise<readonly HydratedChunk[]> {
    if (matches.length === 0) return []

    const chunkIds = matches.map(
      (m) => (m.metadata?.chunkId as string) ?? parseChunkIdFromVectorId(m.id)
    )
    const placeholders = chunkIds.map(() => '?').join(', ')

    const sql = `
      SELECT
        c.chunk_id,
        c.document_id,
        c.source_id,
        c.source_title,
        c.section_title,
        c.section_hierarchy_json,
        c.page_number,
        c.topics_json,
        c.content,
        c.content_hash,
        c.token_count,
        c.char_count,
        c.generation,
        d.title AS document_title,
        d.canonical_url,
        d.publisher,
        d.source_type,
        d.licensing_tier
      FROM chunks c
      INNER JOIN documents d ON c.document_id = d.document_id
      WHERE c.chunk_id IN (${placeholders})
        AND d.ingestion_status = 'completed'
        AND c.generation = d.active_generation;
    `

    let rows: readonly D1RawRow[] = []
    try {
      rows = await this.executeD1Query<D1RawRow>(sql, chunkIds)
    } catch (err) {
      throw new HydrationError(
        `Failed to hydrate chunk records from Cloudflare D1: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    return mapRowsToHydratedChunks(matches, rows)
  }

  private async executeD1Query<T>(
    sql: string,
    params: readonly unknown[]
  ): Promise<readonly T[]> {
    // Path 1: Native Cloudflare Worker Binding (preferred in production edge worker)
    if ('binding' in this.config) {
      try {
        const stmt = this.config.binding.prepare(sql).bind(...params)
        const res = await stmt.all<T>()
        if (res.error) {
          throw new HydrationError(`D1 binding query failed: ${res.error}`)
        }
        if (!res || !Array.isArray(res.results)) {
          throw new HydrationError(
            'D1 binding returned a malformed response: missing results array.'
          )
        }
        return res.results
      } catch (err) {
        if (err instanceof HydrationError) throw err
        throw new HydrationError(
          `D1 binding query failed: ${err instanceof Error ? err.message : String(err)}`
        )
      }
    }

    // Path 2: Cloudflare REST API (used in Node CLI / external scripts)
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}/d1/database/${this.config.d1DatabaseId}/query`

    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sql, params }),
        signal: AbortSignal.timeout(10_000),
      })
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new HydrationError('D1 chunk hydration query timed out after 10000ms.')
      }
      throw new HydrationError(
        `Network error querying D1: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      const sanitized = errorText.startsWith('<') ? '' : `: ${errorText.slice(0, 200)}`
      throw new HydrationError(
        `D1 query failed (HTTP ${response.status})${sanitized}`
      )
    }

    let data: unknown
    try {
      data = await response.json()
    } catch (err) {
      throw new HydrationError(
        `Malformed JSON from D1 query: ${err instanceof Error ? err.message : String(err)}`
      )
    }

    const typedData = data as {
      readonly success?: boolean
      readonly errors?: readonly { readonly message: string }[]
      readonly result?: readonly { readonly results?: readonly T[] }[]
    }

    if (typedData.success === false) {
      const errMsg =
        typedData.errors?.map((e) => e.message).join('; ') || 'Unknown D1 error'
      throw new HydrationError(`D1 query error: ${errMsg}`)
    }

    const results = typedData.result?.[0]?.results
    if (!Array.isArray(results)) {
      throw new HydrationError(
        'Malformed D1 response: missing result[0].results array.'
      )
    }

    return results
  }
}

/**
 * Maps raw D1 query rows back onto the input matches, strictly preserving original vector rank.
 * If a chunk is missing in D1, it is skipped gracefully rather than crashing or inventing content.
 */
function mapRowsToHydratedChunks(
  matches: readonly VectorSearchMatch[],
  rows: readonly D1RawRow[]
): readonly HydratedChunk[] {
  // Index rows by composite key: ${document_id}:${chunk_id}
  const compositeMap = new Map<string, D1RawRow>()
  // Track all rows per canonical chunk_id to detect ambiguity for legacy records
  const rowsByChunkId = new Map<string, D1RawRow[]>()

  for (const r of rows) {
    compositeMap.set(`${r.document_id}:${r.chunk_id}`, r)
    const list = rowsByChunkId.get(r.chunk_id) ?? []
    list.push(r)
    rowsByChunkId.set(r.chunk_id, list)
  }

  const hydrated: HydratedChunk[] = []
  let rank = 1

  for (const match of matches) {
    // 1. Vector ID structure and generation suffix validation
    const parsedFromId = parseVectorRecordId(match.id)
    if (parsedFromId.isMalformed) {
      // Malformed generation suffix on vector ID (e.g. :g0, :g-1, :g1.5, :gabc): reject/drop immediately.
      // Must not silently downgrade to legacy bare ID.
      continue
    }

    // Compact hashed IDs require canonical chunkId in metadata; must not guess from hash
    if (
      match.id.includes('.h-') &&
      (!match.metadata?.chunkId ||
        typeof match.metadata.chunkId !== 'string' ||
        match.metadata.chunkId.trim().length === 0)
    ) {
      continue
    }

    // 2. Generation metadata validation: If generation metadata is supplied, validate it strictly.
    // Undefined, non-numeric, negative, zero, float, NaN, unsafe integer, or non-finite generations must fail closed.
    let metaGen: number | undefined
    if (match.metadata && 'generation' in match.metadata && match.metadata.generation !== undefined) {
      const gen = match.metadata.generation
      if (typeof gen !== 'number' || !Number.isSafeInteger(gen) || gen <= 0) {
        // Malformed generation metadata: reject/drop match immediately
        continue
      }
      metaGen = gen
    }

    // 3. Agreement between metadata generation and vector-ID generation:
    // If both are present, require them to agree (reject mismatch).
    if (metaGen !== undefined && parsedFromId.generation !== undefined && metaGen !== parsedFromId.generation) {
      // Contradiction between metadata generation and vector ID generation: reject match
      continue
    }

    // Authoritative expected generation: metadata generation takes priority if both agreed;
    // if metadata generation is absent, parsed vector-ID generation is the authoritative constraint.
    const expectedGeneration = metaGen ?? parsedFromId.generation

    const baseId =
      (typeof match.metadata?.chunkId === 'string' && match.metadata.chunkId.trim().length > 0)
        ? match.metadata.chunkId.trim()
        : parsedFromId.chunkId

    // Check whether documentId is supplied in metadata
    const hasDocumentIdProperty =
      match.metadata !== undefined &&
      match.metadata !== null &&
      'documentId' in match.metadata &&
      match.metadata.documentId !== undefined

    let row: D1RawRow | undefined

    if (hasDocumentIdProperty) {
      // Document identity was explicitly supplied in metadata: validate it strictly.
      // A supplied but invalid, empty, or whitespace documentId must NEVER fall back to legacy lookup!
      const rawDocId = match.metadata?.documentId
      if (typeof rawDocId !== 'string' || rawDocId.trim().length === 0) {
        // Invalid or empty documentId: reject/drop match safely
        continue
      }
      const docId = rawDocId.trim()
      // Authoritative document-scoped lookup: only resolves within that document
      row = compositeMap.get(`${docId}:${baseId}`)
      // If not found in compositeMap, documentId is unknown, stale, or chunk belongs to another document.
      // Must NEVER fall back to global legacy lookup!
    } else {
      // Document identity was not supplied in metadata: check if vectorId encodes documentId
      if (parsedFromId.documentId) {
        row = compositeMap.get(`${parsedFromId.documentId}:${baseId}`)
      } else {
        // Genuinely absent document identity: legacy fallback with strict ambiguity check.
        // Legacy fallback is allowed ONLY when document identity is genuinely absent and exactly one
        // unambiguous canonical match exists across all documents.
        const candidateRows = rowsByChunkId.get(baseId) ?? rowsByChunkId.get(match.id)
        if (candidateRows && candidateRows.length === 1) {
          // Unambiguous legacy record: exactly one document possesses this chunk ID
          row = candidateRows[0]
        } else if (candidateRows && candidateRows.length > 1) {
          // Ambiguous legacy record: multiple documents possess this chunk ID and match lacks
          // authoritative documentId. Drop match safely rather than hydrating the wrong document.
          row = undefined
        }
      }
    }

    if (!row) {
      // Stale, missing, or ambiguous D1 record: skip gracefully without fabricating data
      continue
    }

    // 4. Generation enforcement against D1 row:
    // If expected generation is defined (either from metadata or parsed from vector ID),
    // it must match row.generation. Old-generation vectors must not hydrate newer active D1 chunks.
    if (expectedGeneration !== undefined && row.generation !== expectedGeneration) {
      continue
    }

    let hierarchy: readonly string[] = []
    if (row.section_hierarchy_json) {
      try {
        const parsed = JSON.parse(row.section_hierarchy_json)
        if (Array.isArray(parsed)) {
          hierarchy = parsed
        }
      } catch {
        hierarchy = []
      }
    }

    let topics: readonly string[] = []
    if (row.topics_json) {
      try {
        const parsed = JSON.parse(row.topics_json)
        if (Array.isArray(parsed)) {
          topics = parsed
        }
      } catch {
        topics = []
      }
    }

    const estTokens = row.token_count ?? Math.ceil(row.char_count / 4)

    hydrated.push({
      chunkId: row.chunk_id,
      documentId: row.document_id,
      sourceId: row.source_id,
      sourceTitle: row.source_title,
      canonicalUrl: row.canonical_url,
      publisher: row.publisher,
      sourceType: row.source_type as CitationSourceType,
      sectionTitle: row.section_title ?? undefined,
      sectionHierarchy: hierarchy,
      pageNumber: row.page_number ?? undefined,
      topics,
      content: row.content,
      contentHash: row.content_hash,
      charCount: row.char_count,
      tokenCount: estTokens,
      score: match.score,
      rank: rank++,
    })
  }

  return hydrated
}

/**
 * In-memory Mock Chunk Hydration Provider for automated testing.
 */
export class MockChunkHydrationProvider implements ChunkHydrationProvider {
  private readonly records = new Map<string, D1RawRow>()

  /**
   * Registers a mock chunk row.
   */
  registerChunk(row: {
    readonly chunkId: string
    readonly documentId: string
    readonly sourceId: string
    readonly sourceTitle: string
    readonly canonicalUrl: string
    readonly publisher: string
    readonly sourceType: CitationSourceType
    readonly sectionTitle?: string
    readonly sectionHierarchy?: readonly string[]
    readonly pageNumber?: number
    readonly topics?: readonly string[]
    readonly content: string
    readonly contentHash: string
    readonly charCount?: number
    readonly tokenCount?: number
    readonly generation?: number
    readonly activeGeneration?: number
    readonly ingestionStatus?: 'pending' | 'completed' | 'failed'
  }): void {
    const charCount = row.charCount ?? row.content.length
    const tokenCount = row.tokenCount ?? Math.ceil(charCount / 4)

    const rawRow = {
      chunk_id: row.chunkId,
      document_id: row.documentId,
      source_id: row.sourceId,
      source_title: row.sourceTitle,
      section_title: row.sectionTitle ?? null,
      section_hierarchy_json: JSON.stringify(row.sectionHierarchy ?? []),
      page_number: row.pageNumber ?? null,
      topics_json: JSON.stringify(row.topics ?? []),
      content: row.content,
      content_hash: row.contentHash,
      token_count: tokenCount,
      char_count: charCount,
      document_title: row.sourceTitle,
      canonical_url: row.canonicalUrl,
      publisher: row.publisher,
      source_type: row.sourceType,
      licensing_tier: 'open-access',
      generation: row.generation ?? 1,
      active_generation: row.activeGeneration ?? (row.generation ?? 1),
      ...(row.ingestionStatus ? { ingestion_status: row.ingestionStatus } : { ingestion_status: 'completed' }),
    } as D1RawRow

    this.records.set(`${row.documentId}:${row.chunkId}`, rawRow)
  }

  /**
   * Removes a chunk from the mock database (useful for testing missing/stale chunk handling).
   */
  removeChunk(chunkId: string, documentId?: string): void {
    if (documentId) {
      this.records.delete(`${documentId}:${chunkId}`)
    } else {
      for (const [key, row] of this.records) {
        if (row.chunk_id === chunkId) {
          this.records.delete(key)
        }
      }
    }
  }

  /**
   * Clears all mock records.
   */
  clear(): void {
    this.records.clear()
  }

  async hydrateChunks(
    matches: readonly VectorSearchMatch[]
  ): Promise<readonly HydratedChunk[]> {
    const activeRows: D1RawRow[] = []
    for (const [, row] of this.records) {
      const rowAny = row as unknown as {
        readonly ingestion_status?: string
        readonly generation?: number
        readonly active_generation?: number
      }
      if (rowAny.ingestion_status && rowAny.ingestion_status !== 'completed') {
        continue
      }
      if (
        rowAny.generation !== undefined &&
        rowAny.active_generation !== undefined &&
        rowAny.generation !== rowAny.active_generation
      ) {
        continue
      }
      activeRows.push(row)
    }

    return mapRowsToHydratedChunks(matches, activeRows)
  }
}
