/**
 * Arca Hybrid Retrieval & Reciprocal Rank Fusion (RRF) Engine (Phase 10.3)
 *
 * Implements standard Reciprocal Rank Fusion (RRF) combining dense semantic vector rankings
 * with sparse BM25 lexical rankings:
 *
 * Mathematical formulation:
 * - RRF score: RRF(d) = sum_{m in {semantic, lexical}} [ 1 / (k + rank_m(d)) ]
 * - Standard smoothing constant: k = 60 (Cormack et al., SIGIR 2009)
 *
 * Preserves candidate lineage, component ranks, and raw scores for failure analysis.
 */

export interface CandidateRank {
  readonly rank: number
  readonly chunkId: string
  readonly score: number
  readonly documentId?: string
  readonly sourceId?: string
  readonly sectionTitle?: string
}

export interface HybridCandidateMatch {
  readonly rank: number
  readonly chunkId: string
  readonly rrfScore: number
  readonly semanticRank: number | null
  readonly semanticScore: number | null
  readonly lexicalRank: number | null
  readonly lexicalScore: number | null
  readonly documentId?: string
  readonly sourceId?: string
  readonly sectionTitle?: string
}

export interface RrfOptions {
  /** RRF smoothing constant (default: 60) */
  readonly k?: number
  /** Weight for semantic rank (default: 1.0) */
  readonly semanticWeight?: number
  /** Weight for lexical rank (default: 1.0) */
  readonly lexicalWeight?: number
  /** Maximum number of fused results to return */
  readonly topK?: number
}

/**
 * Fuses ranked results from semantic and lexical retrievers using Reciprocal Rank Fusion.
 */
export function fuseReciprocalRank(
  semanticCandidates: readonly CandidateRank[],
  lexicalCandidates: readonly CandidateRank[],
  options?: RrfOptions
): readonly HybridCandidateMatch[] {
  const k = options?.k ?? 60
  const semanticWeight = options?.semanticWeight ?? 1.0
  const lexicalWeight = options?.lexicalWeight ?? 1.0

  interface Accumulator {
    chunkId: string
    rrfScore: number
    semanticRank: number | null
    semanticScore: number | null
    lexicalRank: number | null
    lexicalScore: number | null
    documentId?: string
    sourceId?: string
    sectionTitle?: string
  }

  const map = new Map<string, Accumulator>()

  // Process semantic candidates
  for (const s of semanticCandidates) {
    const rrfComponent = semanticWeight / (k + s.rank)
    map.set(s.chunkId, {
      chunkId: s.chunkId,
      rrfScore: rrfComponent,
      semanticRank: s.rank,
      semanticScore: s.score,
      lexicalRank: null,
      lexicalScore: null,
      documentId: s.documentId,
      sourceId: s.sourceId,
      sectionTitle: s.sectionTitle,
    })
  }

  // Process lexical candidates
  for (const l of lexicalCandidates) {
    const rrfComponent = lexicalWeight / (k + l.rank)
    const existing = map.get(l.chunkId)
    if (existing) {
      existing.rrfScore += rrfComponent
      existing.lexicalRank = l.rank
      existing.lexicalScore = l.score
      if (!existing.documentId) existing.documentId = l.documentId
      if (!existing.sourceId) existing.sourceId = l.sourceId
      if (!existing.sectionTitle) existing.sectionTitle = l.sectionTitle
    } else {
      map.set(l.chunkId, {
        chunkId: l.chunkId,
        rrfScore: rrfComponent,
        semanticRank: null,
        semanticScore: null,
        lexicalRank: l.rank,
        lexicalScore: l.score,
        documentId: l.documentId,
        sourceId: l.sourceId,
        sectionTitle: l.sectionTitle,
      })
    }
  }

  const combined = Array.from(map.values())

  // Sort descending by rrfScore; tie-break deterministically by chunkId
  combined.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore
    return a.chunkId.localeCompare(b.chunkId)
  })

  const topK = options?.topK ?? combined.length

  return combined.slice(0, topK).map((item, idx) => ({
    rank: idx + 1,
    chunkId: item.chunkId,
    rrfScore: Number(item.rrfScore.toFixed(6)),
    semanticRank: item.semanticRank,
    semanticScore: item.semanticScore,
    lexicalRank: item.lexicalRank,
    lexicalScore: item.lexicalScore,
    documentId: item.documentId,
    sourceId: item.sourceId,
    sectionTitle: item.sectionTitle,
  }))
}
