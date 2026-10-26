/**
 * Arca Retrieval Strategy Comparison CLI (Phase 10.3)
 *
 * Reproducible command-line benchmark comparing:
 * 1. Condition A: Dense Semantic Baseline (Cloudflare Vectorize bge-base-en-v1.5)
 * 2. Condition B: Sparse Lexical Baseline (BM25 on 16 verified corpus chunks)
 * 3. Condition C: Hybrid Retrieval (Dense Semantic + BM25 via Reciprocal Rank Fusion, k=60)
 *
 * Usage:
 *   npm run eval:compare
 *   or: node --experimental-strip-types evaluation/compare-cli.ts
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runStrategyComparison } from './strategy-comparison.ts'

function main(): void {
  console.log('========================================================================')
  console.log('Arca Phase 10.3: Controlled Retrieval Strategy Comparison Benchmark')
  console.log('Dataset: 50 Queries (40 Answerable, 10 Unanswerable/Distractor)')
  console.log('Corpus: 16 Chunks across 4 Approved Landmark Technical Documents')
  console.log('Conditions: Semantic Baseline vs BM25 Lexical vs Hybrid RRF (k=60)')
  console.log('========================================================================\n')

  const report = runStrategyComparison()
  const { semanticBaseline, lexicalBaseline, hybridRrf } = report.summaries

  console.log('------------------------------------------------------------------------')
  console.log('AGGREGATE RETRIEVAL PERFORMANCE SUMMARY')
  console.log('------------------------------------------------------------------------')
  console.log(
    `Metric                              | Semantic (Base) | Lexical (BM25)  | Hybrid (RRF)    `
  )
  console.log(
    `------------------------------------+-----------------+-----------------+-----------------`
  )
  console.log(
    `Hit Rate@3 (Answerable, N=40)       | ${(semanticBaseline.hitRateAt3 * 100).toFixed(1)}%          | ${(lexicalBaseline.hitRateAt3 * 100).toFixed(1)}%          | ${(hybridRrf.hitRateAt3 * 100).toFixed(1)}%         `
  )
  console.log(
    `MRR (Answerable, N=40)              | ${semanticBaseline.mrr.toFixed(4)}          | ${lexicalBaseline.mrr.toFixed(4)}          | ${hybridRrf.mrr.toFixed(4)}         `
  )
  console.log(
    `False Negatives (Answerable, N=40)  | ${semanticBaseline.falseNegatives} / 40          | ${lexicalBaseline.falseNegatives} / 40          | ${hybridRrf.falseNegatives} / 40         `
  )
  console.log(
    `False Positives (Unanswerable, N=10)| ${semanticBaseline.falsePositives} / 10         | ${lexicalBaseline.falsePositives} / 10         | ${hybridRrf.falsePositives} / 10        `
  )
  console.log(
    `Paraphrase Hit Rate@3 (N=5)         | ${(semanticBaseline.paraphraseHitRateAt3 * 100).toFixed(1)}%          | ${(lexicalBaseline.paraphraseHitRateAt3 * 100).toFixed(1)}%          | ${(hybridRrf.paraphraseHitRateAt3 * 100).toFixed(1)}%         `
  )
  console.log(
    `Paraphrase MRR (N=5)                | ${semanticBaseline.paraphraseMrr.toFixed(4)}          | ${lexicalBaseline.paraphraseMrr.toFixed(4)}          | ${hybridRrf.paraphraseMrr.toFixed(4)}         `
  )
  console.log(
    `Cross-Cutting eval-05 First Rank    | Rank ${semanticBaseline.crossCuttingEval05Rank}           | Rank ${lexicalBaseline.crossCuttingEval05Rank}           | Rank ${hybridRrf.crossCuttingEval05Rank}          `
  )
  console.log(
    `Cross-Cutting eval-35 First Rank    | Rank ${semanticBaseline.crossCuttingEval35Rank}           | Rank ${lexicalBaseline.crossCuttingEval35Rank}           | Rank ${hybridRrf.crossCuttingEval35Rank}          `
  )
  console.log('------------------------------------------------------------------------\n')

  console.log('------------------------------------------------------------------------')
  console.log('CROSS-CUTTING QUERY ANALYSIS')
  console.log('------------------------------------------------------------------------')
  const { eval05, eval35 } = report.crossCuttingAnalysis
  console.log(`[eval-05]: "${eval05.query}"`)
  console.log(`- Expected: ${eval05.expectedChunkIds.join(', ')}`)
  console.log(
    `- Semantic Rank: ${eval05.semanticRank} | Lexical Rank: ${eval05.lexicalRank} | Hybrid Rank: ${eval05.hybridRank}`
  )
  console.log(`- Top-3 Hybrid Chunks: ${eval05.hybridTop3Ids.join(', ')}\n`)

  console.log(`[eval-35]: "${eval35.query}"`)
  console.log(`- Expected: ${eval35.expectedChunkIds.join(', ')}`)
  console.log(
    `- Semantic Rank: ${eval35.semanticRank} | Lexical Rank: ${eval35.lexicalRank} | Hybrid Rank: ${eval35.hybridRank}`
  )
  console.log(`- Top-3 Hybrid Chunks: ${eval35.hybridTop3Ids.join(', ')}\n`)

  console.log('------------------------------------------------------------------------')
  console.log('QUERY-LEVEL RANK MOVEMENTS (HYBRID VS SEMANTIC BASELINE)')
  console.log('------------------------------------------------------------------------')
  console.log('Improvements (Hybrid rank < Semantic rank):')
  if (report.improvements.length === 0) {
    console.log('  None')
  } else {
    for (const imp of report.improvements) {
      console.log(
        `  - ${imp.queryId} [${imp.category}]: Rank ${imp.semanticRank} -> Rank ${imp.hybridRank} ("${imp.query}")`
      )
    }
  }

  console.log('\nRegressions (Hybrid rank > Semantic rank):')
  if (report.regressions.length === 0) {
    console.log('  None')
  } else {
    for (const reg of report.regressions) {
      console.log(
        `  - ${reg.queryId} [${reg.category}]: Rank ${reg.semanticRank} -> Rank ${reg.hybridRank} ("${reg.query}")`
      )
      console.log(`    Reason: ${reg.reason}`)
    }
  }
  console.log('------------------------------------------------------------------------\n')

  // Export full JSON report to knowledge artifact
  const exportPath = resolve(
    process.cwd(),
    'knowledge/eval-results-v3-strategy-comparison.json'
  )
  writeFileSync(exportPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(`Exported full strategy comparison artifact to:\n  ${exportPath}\n`)
}

main()
