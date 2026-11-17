/**
 * Arca Structure-Aware Chunker (Phase 4)
 *
 * Slices parsed document sections into bounded, context-aware chunks:
 * - Respects paragraph and sentence boundaries
 * - Retains heading hierarchies and citation provenance
 * - Applies context overlap across split boundaries
 * - Computes deterministic, content-addressable chunk IDs and SHA-256 hashes
 */

import { computeSha256 } from './parser.ts'
import type { IngestionChunk, ParsedDocument, ParsedSection } from './types.ts'

export interface ChunkerOptions {
  /** Target maximum character length per chunk (default ~1600 chars, ~400 tokens) */
  readonly maxCharsPerChunk?: number
  /** Context overlap character length between adjacent split chunks (default ~160 chars, ~40 tokens) */
  readonly overlapChars?: number
  /** Minimum characters required to justify an independent chunk (default 100) */
  readonly minChunkChars?: number
}

export const CHARS_PER_TOKEN = 4 as const
export const CANONICAL_TARGET_CHUNK_TOKENS = 400 as const
export const CANONICAL_CHUNK_OVERLAP_TOKENS = 40 as const
export const CANONICAL_MAX_CHARS = (CANONICAL_TARGET_CHUNK_TOKENS * CHARS_PER_TOKEN) as 1600
export const CANONICAL_OVERLAP_CHARS = (CANONICAL_CHUNK_OVERLAP_TOKENS * CHARS_PER_TOKEN) as 160
export const CANONICAL_MIN_CHARS = 100 as const

export const CANONICAL_CHUNK_OPTIONS: Required<ChunkerOptions> = {
  maxCharsPerChunk: CANONICAL_MAX_CHARS,
  overlapChars: CANONICAL_OVERLAP_CHARS,
  minChunkChars: CANONICAL_MIN_CHARS,
} as const

const DEFAULT_MAX_CHARS = CANONICAL_MAX_CHARS
const DEFAULT_OVERLAP_CHARS = CANONICAL_OVERLAP_CHARS
const DEFAULT_MIN_CHARS = CANONICAL_MIN_CHARS

/**
 * Creates clean, slug-friendly string for deterministic IDs.
 */
function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
}

/**
 * Chunks a ParsedDocument into discrete IngestionChunk instances.
 */
export function chunkDocument(
  doc: ParsedDocument,
  options?: ChunkerOptions
): IngestionChunk[] {
  const maxChars = options?.maxCharsPerChunk ?? DEFAULT_MAX_CHARS
  const overlapChars = options?.overlapChars ?? DEFAULT_OVERLAP_CHARS
  const minChars = options?.minChunkChars ?? DEFAULT_MIN_CHARS

  const chunks: IngestionChunk[] = []
  let globalSequenceIndex = 0

  for (const section of doc.sections) {
    const sectionChunks = chunkSection(
      doc,
      section,
      maxChars,
      overlapChars,
      minChars,
      globalSequenceIndex
    )
    chunks.push(...sectionChunks)
    globalSequenceIndex += sectionChunks.length
  }

  return chunks
}

/**
 * Splits a single paragraph that exceeds maxChars into sentence-bounded slices.
 */
function splitLargeParagraph(paragraph: string, maxChars: number): string[] {
  if (paragraph.length <= maxChars) {
    return [paragraph]
  }

  const sentences = paragraph.split(/(?<=[.!?])\s+/)
  const result: string[] = []
  let curr = ''

  for (const s of sentences) {
    if (!curr) {
      curr = s
      continue
    }
    if (curr.length + s.length + 1 <= maxChars) {
      curr += ` ${s}`
    } else {
      result.push(curr)
      curr = s
    }
  }

  if (curr) {
    if (curr.length > maxChars) {
      for (let i = 0; i < curr.length; i += maxChars) {
        result.push(curr.slice(i, i + maxChars))
      }
    } else {
      result.push(curr)
    }
  }

  return result
}

/**
 * Chunks an individual ParsedSection respecting paragraph boundaries.
 */
function chunkSection(
  doc: ParsedDocument,
  section: ParsedSection,
  maxChars: number,
  overlapChars: number,
  minChars: number,
  startSequenceIndex: number
): IngestionChunk[] {
  const text = section.content.trim()
  if (!text) return []

  const sourceSlug = doc.sourceId.replace(/^src-/, '')
  const sectionSlug = slugify(section.heading) || 'section'
  const safeOverlap = Math.min(overlapChars, Math.floor(maxChars * 0.4))

  // Helper ensuring chunk IDs never exceed Cloudflare Vectorize's 64-byte ID limit
  const buildChunkId = (hashPrefix: string, seqIdx?: number): string => {
    const seqSuffix = seqIdx !== undefined ? `-${seqIdx}` : ''
    const prefix = 'chk-'
    const suffix = `${seqSuffix}-${hashPrefix}`
    const available = Math.max(10, 64 - prefix.length - suffix.length)
    const srcPart = sourceSlug.slice(0, 20)
    const secPart = sectionSlug.slice(0, Math.max(5, available - srcPart.length - 1))
    const id = `${prefix}${srcPart}-${secPart}${suffix}`
    return id.length > 64 ? `${id.slice(0, 64 - suffix.length)}${suffix}` : id
  }

  // If section already fits within maxChars, emit a single chunk
  if (text.length <= maxChars) {
    const hash = computeSha256(text)
    const hashPrefix = hash.slice(0, 8)
    const chunkId = buildChunkId(hashPrefix)
    const estTokens = Math.ceil(text.length / 4)

    return [
      {
        chunkId,
        documentId: doc.documentId,
        sourceId: doc.sourceId,
        sourceTitle: doc.title,
        sectionTitle: section.heading,
        sectionHierarchy: section.hierarchy,
        topics: doc.topics,
        content: text,
        contentHash: hash,
        charCount: text.length,
        tokenCount: estTokens,
        estimatedTokenCount: estTokens,
        sequenceIndex: startSequenceIndex,
      },
    ]
  }

  // Pre-process paragraphs: split any individual paragraph that exceeds maxChars
  const rawParagraphs = text.split(/\n\n+/)
  const paragraphs: string[] = []
  for (const raw of rawParagraphs) {
    const clean = raw.trim()
    if (!clean) continue
    if (clean.length > maxChars) {
      paragraphs.push(...splitLargeParagraph(clean, maxChars))
    } else {
      paragraphs.push(clean)
    }
  }

  const textSlices: string[] = []
  let currentSlice = ''

  for (const para of paragraphs) {
    if (!currentSlice) {
      currentSlice = para
      continue
    }

    if (currentSlice.length + para.length + 2 <= maxChars) {
      currentSlice += `\n\n${para}`
    } else {
      textSlices.push(currentSlice)

      // Apply overlap: capture trailing text from currentSlice as context prefix
      const overlapPrefix =
        currentSlice.length > safeOverlap
          ? currentSlice.slice(-safeOverlap).trim()
          : currentSlice

      currentSlice = overlapPrefix ? `${overlapPrefix}\n\n${para}` : para
    }
  }

  if (currentSlice.trim().length >= minChars) {
    textSlices.push(currentSlice.trim())
  } else if (textSlices.length > 0 && currentSlice.trim().length > 0) {
    const lastIdx = textSlices.length - 1
    const lastSlice = textSlices[lastIdx]
    if (lastSlice !== undefined) {
      textSlices[lastIdx] = `${lastSlice}\n\n${currentSlice.trim()}`
    }
  }

  return textSlices.map((slice, idx) => {
    const hash = computeSha256(slice)
    const hashPrefix = hash.slice(0, 8)
    const chunkId = buildChunkId(hashPrefix, idx + 1)
    const estTokens = Math.ceil(slice.length / 4)

    return {
      chunkId,
      documentId: doc.documentId,
      sourceId: doc.sourceId,
      sourceTitle: doc.title,
      sectionTitle: section.heading,
      sectionHierarchy: section.hierarchy,
      topics: doc.topics,
      content: slice,
      contentHash: hash,
      charCount: slice.length,
      tokenCount: estTokens,
      estimatedTokenCount: estTokens,
      sequenceIndex: startSequenceIndex + idx,
    }
  })
}
