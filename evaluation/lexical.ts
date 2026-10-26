/**
 * Arca BM25 Lexical Retrieval Engine (Phase 10.3)
 *
 * Implements dependency-free, zero-network BM25 lexical retrieval over
 * the authoritative 16 corpus chunks parsed from ARCA_APPROVED_SEEDS.
 *
 * Mathematical formulation:
 * - BM25 score: sum over query terms of IDF(qi) * [f(qi, D) * (k1 + 1)] / [f(qi, D) + k1 * (1 - b + b * (|D| / avgdl))]
 * - Standard Robertson-Spärck Jones IDF: ln(1 + (N - df + 0.5) / (df + 0.5))
 * - Standard tuning parameters: k1 = 1.2, b = 0.75
 */

import { getVerifiedCorpusChunks, tokenizeTechnicalText } from './corpus.ts'
import type { IngestionChunk } from '../ingestion/types.ts'

export interface LexicalCandidateMatch {
  readonly rank: number
  readonly chunkId: string
  readonly score: number
  readonly documentId?: string
  readonly sourceId?: string
  readonly sectionTitle?: string
}

interface IndexedChunkDocument {
  readonly chunkId: string
  readonly documentId: string
  readonly sourceId: string
  readonly sectionTitle?: string
  readonly tokens: readonly string[]
  readonly termFrequencies: Map<string, number>
  readonly length: number
}

export class BM25Retriever {
  private readonly indexedDocs: readonly IndexedChunkDocument[]
  private readonly docFreq = new Map<string, number>()
  private readonly avgDocLength: number
  private readonly totalDocs: number
  readonly k1: number
  readonly b: number

  constructor(
    chunks: readonly IngestionChunk[] = getVerifiedCorpusChunks(),
    k1 = 1.2,
    b = 0.75
  ) {
    this.k1 = k1
    this.b = b
    this.totalDocs = Math.max(1, chunks.length)

    // Build index
    const docs: IndexedChunkDocument[] = []
    let totalLength = 0

    for (const chunk of chunks) {
      const fullText = `${chunk.sectionTitle ?? ''} ${chunk.sectionHierarchy.join(' ')} ${chunk.topics.join(' ')} ${chunk.content}`
      const tokens = tokenizeTechnicalText(fullText)
      const tf = new Map<string, number>()
      for (const t of tokens) {
        tf.set(t, (tf.get(t) ?? 0) + 1)
      }

      docs.push({
        chunkId: chunk.chunkId,
        documentId: chunk.documentId,
        sourceId: chunk.sourceId,
        sectionTitle: chunk.sectionTitle,
        tokens,
        termFrequencies: tf,
        length: tokens.length,
      })
      totalLength += tokens.length
    }

    this.indexedDocs = docs
    this.avgDocLength = totalLength / this.totalDocs

    // Document frequencies (number of documents containing term t)
    for (const doc of this.indexedDocs) {
      for (const term of doc.termFrequencies.keys()) {
        this.docFreq.set(term, (this.docFreq.get(term) ?? 0) + 1)
      }
    }
  }

  /**
   * Scores a single document against query terms using Robertson-Spärck Jones BM25.
   */
  scoreDocument(queryTokens: readonly string[], doc: IndexedChunkDocument): number {
    if (queryTokens.length === 0 || doc.length === 0) {
      return 0
    }

    let totalScore = 0

    for (const term of queryTokens) {
      const tf = doc.termFrequencies.get(term) ?? 0
      if (tf === 0) continue

      const df = this.docFreq.get(term) ?? 0
      // Standard Robertson-Spärck Jones IDF with smoothing
      const idf = Math.log(1 + (this.totalDocs - df + 0.5) / (df + 0.5))

      // BM25 term saturation & document length normalization
      const numerator = tf * (this.k1 + 1)
      const denominator =
        tf + this.k1 * (1 - this.b + this.b * (doc.length / this.avgDocLength))

      totalScore += idf * (numerator / denominator)
    }

    return Number(totalScore.toFixed(4))
  }

  /**
   * Retrieves and ranks corpus chunks for a given natural-language query.
   */
  retrieve(
    query: string,
    options?: { readonly topK?: number; readonly minScore?: number }
  ): readonly LexicalCandidateMatch[] {
    const queryTokens = tokenizeTechnicalText(query)
    const topK = options?.topK ?? this.totalDocs
    const minScore = options?.minScore ?? 0

    const scored = this.indexedDocs.map((doc) => ({
      chunkId: doc.chunkId,
      documentId: doc.documentId,
      sourceId: doc.sourceId,
      sectionTitle: doc.sectionTitle,
      score: this.scoreDocument(queryTokens, doc),
    }))

    // Sort descending by score; tie-break deterministically by chunkId
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return a.chunkId.localeCompare(b.chunkId)
    })

    const filtered = scored.filter((item) => item.score >= minScore)

    return filtered.slice(0, topK).map((item, idx) => ({
      rank: idx + 1,
      chunkId: item.chunkId,
      score: item.score,
      documentId: item.documentId,
      sourceId: item.sourceId,
      sectionTitle: item.sectionTitle,
    }))
  }
}
