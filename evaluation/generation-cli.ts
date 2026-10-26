/**
 * Arca Generation & Grounding Evaluation Benchmark CLI (Phase 10.5)
 *
 * Reproducible command-line benchmark evaluating LLM Q&A generation quality:
 * - Answerable Queries: Grounded technical reasoning, valid citation resolution, zero false abstentions.
 * - Unanswerable & Distractor Queries: Evidence boundary disclosure, zero false citations.
 * - Architecture Grounding: Verified component references, absent component handling.
 * - Schema & Contract Adherence: Strictly valid JSON, zero code fence wraps.
 *
 * Usage:
 *   npm run eval:generation
 *   or: node --experimental-strip-types evaluation/generation-cli.ts
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runGenerationEvaluation } from './generation-harness.ts'

async function main(): Promise<void> {
  console.log('========================================================================')
  console.log('Arca Phase 10.5: Generation Quality, Grounding & Abstention Benchmark')
  console.log('Model: @cf/meta/llama-3.3-70b-instruct-fp8-fast (ArchitectureQaEngine)')
  console.log('Dataset: 50 Queries (40 Answerable, 10 Unanswerable/Distractor)')
  console.log('========================================================================\n')

  const report = await runGenerationEvaluation()
  const { summary } = report

  console.log('------------------------------------------------------------------------')
  console.log('GENERATION QUALITY & ABSTENTION SUMMARY')
  console.log('------------------------------------------------------------------------')
  console.log(`Total Queries Evaluated:            ${summary.totalQueries}`)
  console.log(`- Answerable Queries:               ${summary.answerableQueries}`)
  console.log(`- Unanswerable / Distractor Queries: ${summary.unanswerableQueries}`)
  console.log('------------------------------------------------------------------------')
  console.log(
    `Citation Integrity Rate:            ${(summary.citationIntegrityRate * 100).toFixed(1)}% (Authentic / verified citations)`
  )
  console.log(
    `Total Citations Generated:          ${summary.totalCitationsGenerated}`
  )
  console.log(
    `Total Hallucinated Citations:       ${summary.totalHallucinatedCitations}`
  )
  console.log(
    `Unanswerable Abstention Accuracy:   ${(summary.abstentionAccuracyRate * 100).toFixed(1)}% (Disclosed evidence limits)`
  )
  console.log(
    `False Abstention Rate:              ${(summary.falseAbstentionRate * 100).toFixed(1)}% (Answerable falsely rejected)`
  )
  console.log(
    `Component Grounding Rate:           ${(summary.componentGroundingRate * 100).toFixed(1)}% (Valid topology references)`
  )
  console.log(
    `Schema Adherence Rate:              ${(summary.schemaAdherenceRate * 100).toFixed(1)}% (Strict JSON contract compliance)`
  )
  console.log(
    `Overall Benchmark Pass Rate:        ${(summary.overallPassedRate * 100).toFixed(1)}%`
  )
  console.log('------------------------------------------------------------------------\n')

  if (report.failureCases.length > 0) {
    console.log('------------------------------------------------------------------------')
    console.log('FAILED EVALUATION CASES')
    console.log('------------------------------------------------------------------------')
    for (const fail of report.failureCases) {
      console.log(`- [${fail.queryId}] ${fail.query}`)
      for (const issue of fail.issues) {
        console.log(`    Issue: ${issue}`)
      }
    }
    console.log('------------------------------------------------------------------------\n')
  }

  // Export full JSON report to knowledge artifact
  const exportPath = resolve(
    process.cwd(),
    'knowledge/eval-results-v4-generation.json'
  )
  writeFileSync(exportPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(`Exported full generation evaluation artifact to:\n  ${exportPath}\n`)
}

main().catch((err) => {
  console.error('Generation evaluation benchmark failed:', err)
  process.exit(1)
})
