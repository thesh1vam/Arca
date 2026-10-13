/**
 * Knowledge Base Foundations & Provenance Types (Phase 3)
 *
 * Defines the canonical catalogue, taxonomy, licensing, and metadata structures
 * governing Arca's curated knowledge base. Aligns directly with domain citation
 * models while establishing contract boundaries for Phase 4 ingestion.
 */

import type {
  CitationSourceType,
  ComponentType,
  KnownConnectionProtocol,
  RiskCategory,
} from '@/domain'

/**
 * Top-level knowledge domains categorizing distributed system engineering literature.
 */
export type KnowledgeDomain =
  | 'distributed-systems'
  | 'storage-databases'
  | 'caching'
  | 'networking-communication'
  | 'scalability-patterns'
  | 'reliability-resilience'
  | 'security-identity'
  | 'event-driven-messaging'
  | 'observability-operations'

/**
 * An individual topic node within the system-design taxonomy.
 */
export interface TaxonomyTopic {
  /** Stable unique topic slug (e.g. 'leaderless-replication', 'consistent-hashing') */
  readonly id: string
  /** Parent knowledge domain */
  readonly domain: KnowledgeDomain
  /** Human-readable topic display name */
  readonly name: string
  /** Detailed architectural scope of the topic */
  readonly description: string
  /** Core architectural component types related to this topic */
  readonly relevantComponentTypes: readonly ComponentType[]
  /** Relevant communication protocols if applicable */
  readonly relevantProtocols?: readonly KnownConnectionProtocol[]
  /** Architectural risk categories associated with this topic */
  readonly relevantRiskCategories?: readonly RiskCategory[]
}

/**
 * Verification and lifecycle status of a knowledge source.
 * Enforces explicit distinction between proposed and verified items.
 */
export type SourceStatus =
  /** Identified as a candidate source; metadata curated but raw contents not yet fetched/ingested */
  | 'proposed'
  /** Raw content fetched, reviewed for technical depth and relevance, pending chunking */
  | 'reviewed'
  /** Ingested, chunked, and verified for high-signal retrieval in the vector index */
  | 'verified'
  /** Evaluated and rejected due to low quality, paywall, stale patterns, or licensing issues */
  | 'rejected'

/**
 * Usage and copyright classification for knowledge material.
 */
export type LicensingTier =
  /** Open Access research paper (e.g. arXiv, ACM Open Access, USENIX) */
  | 'open-access'
  /** Publicly accessible official engineering documentation / guides */
  | 'public-documentation'
  /** Permissive technical license (e.g. CC-BY, MIT, Apache 2.0 docs) */
  | 'permissive-license'
  /** Proprietary copyrighted work: strictly limited to transformative short citations/snippets under Fair Use */
  | 'fair-use-excerpt-only'
  /** Strictly conceptual reference; no text chunks retained */
  | 'reference-only'

/**
 * Legal and attribution requirements for citing a source.
 */
export interface SourceAttribution {
  /** How the work should be cited in user-facing citations */
  readonly citationText: string
  /** Copyright holder or publishing entity */
  readonly copyrightHolder?: string
  /** License name or legal disclaimer */
  readonly licenseNotice?: string
  /** Whether direct short quotation is permitted */
  readonly allowExcerptQuotation: boolean
}

/**
 * Entry in the curated knowledge source catalogue.
 */
export interface KnowledgeSource {
  /** Stable unique source identifier (e.g. 'src-dynamo-2007', 'src-ddia-kleppmann') */
  readonly id: string
  /** Canonical title of the paper, book, or technical specification */
  readonly title: string
  /** Canonical public URL or DOI */
  readonly canonicalUrl: string
  /** Publishing organization, university, or engineering blog */
  readonly publisher: string
  /** Knowledge source category */
  readonly sourceType: CitationSourceType
  /** Primary authors or corporate contributors */
  readonly authors?: readonly string[]
  /** Year of publication or major release */
  readonly publicationYear?: number
  /** Taxonomy topic slugs covered by this source */
  readonly topics: readonly string[]
  /** Specific technologies or systems examined (e.g. 'DynamoDB', 'Kafka', 'Redis') */
  readonly relevantTechnologies: readonly string[]
  /** Current ingestion lifecycle state */
  readonly status: SourceStatus
  /** Usage and licensing tier */
  readonly licensingTier: LicensingTier
  /** Attribution specification */
  readonly attribution: SourceAttribution
  /** High-level executive summary of architectural relevance */
  readonly summary: string
  /** Foundational system-design principles grounded by this source */
  readonly keyArchitecturalPrinciples: readonly string[]
}

/**
 * Document-level metadata prepared for Phase 4 ingestion.
 */
export interface DocumentMetadata {
  /** Stable unique document identifier */
  readonly documentId: string
  /** Foreign reference to KnowledgeSource.id */
  readonly sourceId: string
  /** Document title */
  readonly title: string
  /** Canonical URL */
  readonly canonicalUrl: string
  /** Publishing entity */
  readonly publisher: string
  /** Source classification */
  readonly sourceType: CitationSourceType
  /** Associated taxonomy topics */
  readonly topics: readonly string[]
  /** Licensing classification */
  readonly licensingTier: LicensingTier
  /** Content hash for change detection */
  readonly contentHash?: string
  /** Ingestion timestamp */
  readonly ingestedAt?: number
}

/**
 * Chunk-level provenance metadata directly aligning with Citation models.
 */
export interface ChunkMetadata {
  /** Stable unique chunk identifier (e.g. 'chk-dynamo-0042') */
  readonly chunkId: string
  /** Parent document identifier */
  readonly documentId: string
  /** Source identifier */
  readonly sourceId: string
  /** Source title */
  readonly sourceTitle: string
  /** Heading or section hierarchy (e.g. ['Section 4: Architecture', '4.2 Partitioning']) */
  readonly sectionHierarchy?: readonly string[]
  /** Primary section title */
  readonly sectionTitle?: string
  /** Page number if applicable */
  readonly pageNumber?: number
  /** Associated taxonomy topics */
  readonly topics: readonly string[]
  /** Component types discussed in this chunk */
  readonly componentTypes?: readonly ComponentType[]
  /** Approximate token length */
  readonly tokenCount?: number
  /** Character length */
  readonly charCount: number
}
