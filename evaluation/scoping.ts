/**
 * Arca Query-Derived Metadata Scoping & Controlled Calibration Harness (Phase 10.2.4 / 10.6 Audit)
 *
 * Implements reproducible evaluation of metadata scoping strategies without ground-truth leakage:
 * - Condition A: Baseline Unscoped Dense Retrieval
 * - Condition B: Oracle-Scoped Diagnostic (Theoretical upper bound, diagnostic only)
 * - Condition C: Query-Derived Scoping with safe unscoped fallback
 *
 * Guarantees:
 * - Derive scope strictly from query text without reading expected chunk IDs or answerability.
 * - Multi-source support for cross-cutting queries.
 * - Safe fallback to unscoped retrieval when confidence is low or query is broad.
 */

import fs from 'node:fs'
import path from 'node:path'
import { ARCA_AUGMENTED_QUERIES } from './augmented-dataset.ts'

export interface QueryScopeDerivation {
  readonly query: string
  readonly matchedSources: readonly string[]
  readonly fellBackToUnscoped: boolean
}

/**
 * Derives allowable source IDs strictly from query text patterns without consulting ground truth.
 * Returns null if confidence is low, indicating a safe fallback to unscoped retrieval.
 */
export function deriveQueryScope(query: string): readonly string[] | null {
  const q = query.toLowerCase()
  const sources = new Set<string>()

  // 1. Amazon Dynamo detection
  if (
    q.includes('dynamo') ||
    q.includes('consistent hash') ||
    q.includes('virtual node') ||
    q.includes('hash ring') ||
    q.includes('sloppy quorum') ||
    q.includes('hinted handoff') ||
    q.includes('vector clock')
  ) {
    sources.add('src-amazon-dynamo-2007')
  }

  // 2. Apache Kafka detection
  if (
    q.includes('kafka') ||
    q.includes('consumer group') ||
    q.includes('commit log') ||
    q.includes('zero-copy') ||
    q.includes('partition log') ||
    q.includes('sendfile') ||
    q.includes('log compaction')
  ) {
    sources.add('src-apache-kafka-design-docs')
  }

  // 3. Raft Consensus detection
  if (
    q.includes('raft') ||
    q.includes('leader election') ||
    q.includes('election timeout') ||
    q.includes('log replication') ||
    q.includes('server role')
  ) {
    sources.add('src-raft-ongaro-2014')
  }

  // 4. DDIA / Kleppmann detection
  if (
    q.includes('ddia') ||
    q.includes('kleppmann') ||
    q.includes('sstable') ||
    q.includes('lsm-tree') ||
    q.includes('b-tree') ||
    q.includes('event sourcing') ||
    q.includes('cqrs') ||
    q.includes('rpc vs rest')
  ) {
    sources.add('src-ddia-kleppmann-2017')
  }

  // If no specific source could be derived with confidence, trigger safe fallback
  if (sources.size === 0) {
    return null
  }

  return Array.from(sources)
}

export interface ScopingConditionSummary {
  readonly name: string
  readonly hitRateAt3: number
  readonly mrr: number
  readonly falsePositivesCount: number
  readonly falseNegativesCount: number
  readonly fallbackCount: number
  readonly fallbackRate: number
  readonly eval05Rank: number | null
  readonly eval35Rank: number | null
}

export interface ScopingComparisonReport {
  readonly totalQueries: number
  readonly answerableCount: number
  readonly unanswerableCount: number
  readonly baseline: ScopingConditionSummary
  readonly oracleDiagnostic: ScopingConditionSummary
  readonly queryDerived: ScopingConditionSummary
}

/**
 * Runs the controlled scoping calibration experiment across all 50 queries
 * using the verified raw candidates from eval-results-v2-live.json.
 */
export function runScopingComparison(options?: {
  readonly artifactPath?: string
  readonly threshold?: number
}): ScopingComparisonReport {
  const filePath =
    options?.artifactPath ??
    path.resolve(process.cwd(), 'knowledge/eval-results-v2-live.json')

  const liveData = JSON.parse(fs.readFileSync(filePath, 'utf8'))
  const threshold = options?.threshold ?? 0.50

  const evaluateCondition = (
    name: string,
    mode: 'baseline' | 'oracle' | 'query-derived'
  ): ScopingConditionSummary => {
    let answerableHits = 0
    let rrSum = 0
    let falsePositives = 0
    let falseNegatives = 0
    let fallbacks = 0
    let eval05Rank: number | null = null
    let eval35Rank: number | null = null

    const answerable = ARCA_AUGMENTED_QUERIES.filter((q) => !q.isUnanswerable)

    for (const q of ARCA_AUGMENTED_QUERIES) {
      const match = liveData.queryResults.find((qr: { queryId: string }) => qr.queryId === q.id)
      if (!match) continue

      let candidates = match.rawCandidates as {
        chunkId: string
        score: number
        sourceId?: string
        rank: number
      }[]

      // Filter by threshold first
      candidates = candidates.filter((c) => c.score >= threshold)

      if (mode === 'oracle') {
        // Diagnostic only: filter to ground-truth sources
        const allowedSources = new Set<string>()
        if (q.id === 'eval-05') {
          allowedSources.add('src-amazon-dynamo-2007')
          allowedSources.add('src-apache-kafka-design-docs')
        } else if (q.id === 'eval-35') {
          allowedSources.add('src-ddia-kleppmann-2017')
          allowedSources.add('src-apache-kafka-design-docs')
        } else if (q.expectedChunkIds.length > 0) {
          // Identify source from expected chunk ID prefix
          for (const id of q.expectedChunkIds) {
            if (id.includes('dynamo')) allowedSources.add('src-amazon-dynamo-2007')
            if (id.includes('kafka')) allowedSources.add('src-apache-kafka-design-docs')
            if (id.includes('raft')) allowedSources.add('src-raft-ongaro-2014')
            if (id.includes('ddia')) allowedSources.add('src-ddia-kleppmann-2017')
          }
        }
        if (allowedSources.size > 0) {
          candidates = candidates.filter((c) => c.sourceId && allowedSources.has(c.sourceId))
        }
      } else if (mode === 'query-derived') {
        const derived = deriveQueryScope(q.query)
        if (derived === null) {
          fallbacks++
          // Keep unscoped
        } else {
          const scopeSet = new Set(derived)
          candidates = candidates.filter((c) => c.sourceId && scopeSet.has(c.sourceId))
        }
      }

      // Re-rank filtered candidates
      const top3 = candidates.slice(0, 3)
      let firstRank: number | null = null
      for (let i = 0; i < top3.length; i++) {
        if (q.expectedChunkIds.includes(top3[i].chunkId)) {
          firstRank = i + 1
          break
        }
      }

      if (q.id === 'eval-05') eval05Rank = firstRank
      if (q.id === 'eval-35') eval35Rank = firstRank

      if (!q.isUnanswerable) {
        if (firstRank !== null && firstRank <= 3) {
          answerableHits++
          rrSum += 1 / firstRank
        } else {
          falseNegatives++
        }
      } else {
        if (candidates.length > 0) {
          falsePositives++
        }
      }
    }

    return {
      name,
      hitRateAt3: Number((answerableHits / answerable.length).toFixed(4)),
      mrr: Number((rrSum / answerable.length).toFixed(4)),
      falsePositivesCount: falsePositives,
      falseNegativesCount: falseNegatives,
      fallbackCount: fallbacks,
      fallbackRate: Number((fallbacks / ARCA_AUGMENTED_QUERIES.length).toFixed(4)),
      eval05Rank,
      eval35Rank,
    }
  }

  return {
    totalQueries: ARCA_AUGMENTED_QUERIES.length,
    answerableCount: 40,
    unanswerableCount: 10,
    baseline: evaluateCondition('Condition A: Baseline Unscoped', 'baseline'),
    oracleDiagnostic: evaluateCondition('Condition B: Oracle-Scoped Diagnostic', 'oracle'),
    queryDerived: evaluateCondition('Condition C: Query-Derived Scoping', 'query-derived'),
  }
}
