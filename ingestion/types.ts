/**
 * Arca Ingestion Pipeline Types (Phase 4)
 *
 * Defines domain types for document extraction, parsing, structure-aware chunking,
 * provenance propagation, embedding batches, and execution summaries.
 */

import type { CitationSourceType } from '../domain/citation.ts'
import type { LicensingTier, SourceStatus } from '../knowledge/types.ts'

/**
 * Result of checking a source candidate against Arca's Source Quality Policy.
 */
export interface SourceEligibilityResult {
  readonly sourceId: string
  readonly status: 'eligible' | 'skipped' | 'rejected'
  readonly reason: string
  readonly licensingTier: LicensingTier
  readonly catalogueStatus: SourceStatus
}

/**
 * Raw unparsed document input provided to the ingestion parser.
 */
export interface RawSourceInput {
  readonly sourceId: string
  readonly content: string
  readonly format?: 'markdown' | 'html' | 'text'
  readonly title?: string
  readonly canonicalUrl?: string
}

/**
 * Individual section parsed from a document, preserving heading hierarchy.
 */
export interface ParsedSection {
  /** Section heading title (e.g. "Partitioning Algorithm") */
  readonly heading: string
  /** Full hierarchy chain (e.g. ["Section 4: Architecture", "4.2 Partitioning"]) */
  readonly hierarchy: readonly string[]
  /** Header depth level (1 for h1, 2 for h2, etc.) */
  readonly level: number
  /** Text content within this section, excluding child subsections */
  readonly content: string
}

/**
 * Parsed document structure ready for chunking.
 */
export interface ParsedDocument {
  readonly documentId: string
  readonly sourceId: string
  readonly title: string
  readonly canonicalUrl: string
  readonly publisher: string
  readonly sourceType: CitationSourceType
  readonly topics: readonly string[]
  readonly licensingTier: LicensingTier
  readonly sections: readonly ParsedSection[]
  readonly rawContent: string
  readonly contentHash: string
}

/**
 * A discrete structure-aware text chunk prepared for embedding and persistence.
 * Maps directly to knowledge ChunkMetadata and domain Citation models.
 */
export interface IngestionChunk {
  /** Deterministic content-addressable chunk ID (e.g. 'chk-dynamo-partitioning-3a1b') */
  readonly chunkId: string
  /** Foreign key to parent document */
  readonly documentId: string
  /** Foreign key to catalogue source */
  readonly sourceId: string
  /** Title of the originating document */
  readonly sourceTitle: string
  /** Immediate section title */
  readonly sectionTitle?: string
  /** Full ancestral heading breadcrumbs */
  readonly sectionHierarchy: readonly string[]
  /** Associated taxonomy topics */
  readonly topics: readonly string[]
  /** Clean normalized textual passage */
  readonly content: string
  /** SHA-256 hash of the content string */
  readonly contentHash: string
  /** Character length */
  readonly charCount: number
  /** Estimated token length based on character heuristic (ceil(charCount / 4)) */
  readonly tokenCount: number
  /** Alias explicitly denoting tokenCount is an estimate, not a native tokenizer output */
  readonly estimatedTokenCount?: number
  /** Generated embedding vector if computed */
  readonly embedding?: readonly number[]
  /** Sequence index within the source document */
  readonly sequenceIndex: number
}

/**
 * Vector record format matching Cloudflare Vectorize v2 NDJSON specification.
 */
export interface VectorizeRecord {
  readonly id: string
  readonly values: readonly number[]
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}

/**
 * Result of saving chunks to storage.
 */
export interface StorageSaveResult {
  readonly d1Saved: number
  readonly vectorizeSaved: number
  readonly d1Planned: number
  readonly vectorizePlanned: number
  readonly staleChunksPruned: number
  /** Last mutation ID confirmed or enqueued during chunk persistence */
  readonly lastMutationId?: string
  /** All Vectorize mutation IDs confirmed as processed during this operation */
  readonly confirmedMutationIds?: readonly string[]
}

/**
 * Detailed report of cross-store chunk reconciliation between Cloudflare D1 and Vectorize.
 */
export interface ChunkReconciliationReport {
  /** Chunks confirmed to exist in both D1 and Vectorize with matching content hash and metadata */
  readonly fullyConsistentChunkIds: ReadonlySet<string>
  /** Chunks missing in one or both stores, or whose content changed, requiring new embedding generation */
  readonly chunksNeedingEmbedding: readonly IngestionChunk[]
  /** Chunks whose embeddings exist in Vectorize and can be reused to repair D1 or Vectorize metadata without re-embedding */
  readonly chunksWithExistingVectors: readonly {
    readonly chunk: IngestionChunk
    readonly vector: readonly number[]
    readonly action: 'repair_vector' | 'repair_d1' | 'repair_metadata'
  }[]
}

/**
 * Comprehensive summary report of an ingestion execution run.
 * Strictly separates live executed operations from planned/simulated operations.
 */
export interface IngestionRunSummary {
  readonly totalSourcesEvaluated: number
  readonly eligibleSources: number
  readonly skippedSources: number
  readonly rejectedSources: number
  readonly documentsParsed: number
  readonly chunksCreated: number
  readonly chunksDeduplicated: number
  /** Actual live embeddings generated against Workers AI (0 in dry-run mode) */
  readonly liveEmbeddingsGenerated: number
  /** Simulated embeddings generated during dry-run (0 in live mode) */
  readonly simulatedEmbeddingsGenerated: number
  /** Actual rows written to Cloudflare D1 (0 in dry-run mode) */
  readonly d1RecordsWritten: number
  /** Planned D1 rows calculated during dry-run */
  readonly d1RecordsPlanned: number
  /** Actual vectors stored in Cloudflare Vectorize (0 in dry-run mode) */
  readonly vectorizeRecordsStored: number
  /** Planned vector records calculated during dry-run */
  readonly vectorizeRecordsPlanned: number
  /** Stale chunks/vectors pruned on document re-ingestion */
  readonly staleChunksPruned: number
  /** Last confirmed or enqueued mutation ID */
  readonly lastMutationId?: string
  /** All Vectorize mutation IDs verified during execution */
  readonly confirmedMutationIds?: readonly string[]
  readonly errors: readonly {
    readonly sourceId: string
    readonly stage: string
    readonly message: string
  }[]
  readonly dryRun: boolean
  readonly durationMs: number
}
