/**
 * Canonical Citation Domain Model (Phase 2.3)
 *
 * Grounding citations referencing knowledge chunks and source/document metadata
 * from RAG retrieval, without requiring fabricated URLs or artificial source details.
 */

export type CitationSourceType =
  | 'paper'
  | 'book'
  | 'documentation'
  | 'whitepaper'
  | 'case-study'
  | 'article'
  | 'other'

/**
 * Supporting knowledge citation grounding an architectural decision or component choice.
 */
export interface Citation {
  /** Unique stable citation identifier */
  readonly id: string
  /** Title of the originating document, book, or paper */
  readonly sourceTitle: string
  /** Stable identifier of the parent document in the knowledge corpus */
  readonly documentId?: string
  /** Stable identifier of the retrieved text/vector chunk */
  readonly chunkId?: string
  /** Typology of the knowledge source */
  readonly sourceType?: CitationSourceType
  /** Primary author or organization attribution */
  readonly author?: string
  /** Specific chapter, section, or heading */
  readonly section?: string
  /** Direct text passage or snippet retrieved from the knowledge chunk */
  readonly snippet: string
  /** Similarity or relevance score computed during retrieval, if applicable */
  readonly relevanceScore?: number
  /** Additional structured document metadata */
  readonly metadata?: Readonly<Record<string, string | number | boolean>>
}
