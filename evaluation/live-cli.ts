/**
 * Arca Live Retrieval Evaluation Benchmark CLI (Phase 10.2)
 *
 * Runs the live retrieval evaluation against Cloudflare Workers AI, Vectorize, and D1.
 * Captures raw candidate rankings and scores, threshold sweep analytics, score distributions,
 * and component latency metrics.
 *
 * Exports complete results to knowledge/eval-results-v2-live.json.
 *
 * Usage:
 *   npm run eval:live
 *   or: node --experimental-strip-types evaluation/live-cli.ts
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ARCA_AUGMENTED_EVALUATION_DATASET } from './augmented-dataset.ts'
import { runLiveRetrievalEvaluation } from './live-runner.ts'

async function main(): Promise<void> {
  console.log('================================================================');
  console.log('Arca Phase 10.2: Live Dense Retrieval Evaluation Benchmark');
  console.log('Provider: Cloudflare Workers AI (@cf/baai/bge-base-en-v1.5, 768-dim)');
  console.log('Index: Cloudflare Vectorize (arca-knowledge-base, metric: cosine)');
  console.log('Hydration: Cloudflare D1 (arca-knowledge-db)');
  console.log('Corpus: 16 Chunks across 4 Approved Landmark Technical Documents');
  console.log('Dataset: 50 Queries (40 Answerable, 10 Unanswerable / Distractors)');
  console.log('================================================================\n');

  console.log('Executing live evaluation across 50 queries (with 250ms batch throttling)...\n');
  const report = await runLiveRetrievalEvaluation({
    dataset: ARCA_AUGMENTED_EVALUATION_DATASET,
    topK: 16,
    productionMinScore: 0.50,
  });

  // Save report artifact
  const outputPath = resolve(process.cwd(), 'knowledge', 'eval-results-v2-live.json');
  writeFileSync(outputPath, JSON.stringify(report, null, 2), 'utf-8');
  console.log(`\nMachine-readable live evaluation artifact saved to:\n  ${outputPath}\n`);

  // Print Summary Table
  console.log('================================================================');
  console.log('Query-Level Verification Table (Live Dense Cosine Embeddings)');
  console.log('================================================================');
  console.log(
    'ID'.padEnd(10),
    'Category'.padEnd(23),
    'Ans?'.padEnd(6),
    'Hit@3'.padEnd(7),
    'Rank'.padEnd(6),
    'RR'.padEnd(6),
    'TopScore'.padEnd(10),
    'RelScore'.padEnd(10),
    'Top Retrieved Chunk'
  );
  console.log('-'.repeat(110));

  for (const q of report.queryResults) {
    const ansStr = q.isUnanswerable ? 'No' : 'Yes';
    const hitStr = q.isUnanswerable
      ? (q.productionSelection.selectedChunkIds.length === 0 ? 'TN (ok)' : 'FP (fail)')
      : (q.hitAt3 ? 'Hit' : 'Miss');
    const rankStr = q.firstRelevantRank !== null ? String(q.firstRelevantRank) : '-';
    const rrStr = q.reciprocalRank ? q.reciprocalRank.toFixed(2) : '0.00';
    const topScoreStr = q.topRawScore !== null ? q.topRawScore.toFixed(3) : '-';
    const relScoreStr = q.firstRelevantScore !== null ? q.firstRelevantScore.toFixed(3) : '-';
    const topChunk = q.rawCandidates[0]?.chunkId ? q.rawCandidates[0].chunkId.slice(0, 32) : '(none)';

    console.log(
      q.queryId.padEnd(10),
      q.category.padEnd(23),
      ansStr.padEnd(6),
      hitStr.padEnd(7),
      rankStr.padEnd(6),
      rrStr.padEnd(6),
      topScoreStr.padEnd(10),
      relScoreStr.padEnd(10),
      topChunk
    );
  }

  // Print Aggregate Summary
  console.log('\n================================================================');
  console.log('Aggregate Benchmark Summary (Small-Corpus Pilot):');
  console.log('================================================================');
  console.log(`  Total Queries Evaluated:       ${report.metrics.totalQueries}`);
  console.log(`  Answerable Queries:            ${report.metrics.answerableQueries}`);
  console.log(`  Unanswerable Queries:          ${report.metrics.unanswerableQueries}`);
  console.log(`  Hit Rate@3 (Answerable):       ${(report.metrics.hitRateAt3 * 100).toFixed(1)}%`);
  console.log(`  Mean Reciprocal Rank (MRR):    ${report.metrics.mrr.toFixed(4)}`);
  console.log(`  Unanswerable Accuracy:         ${(report.metrics.unanswerableAccuracy * 100).toFixed(1)}%`);
  console.log(`  Failures Count (at minScore 0.50): ${report.failures.length}`);

  // Print Score Distribution Analytics
  console.log('\n================================================================');
  console.log('Score Distribution Analytics (Raw Cosine Similarities):');
  console.log('================================================================');
  console.log('Answerable Top-1 Scores:');
  console.log(`  Min:  ${report.scoreDistributions.answerableTopScores.min.toFixed(4)}`);
  console.log(`  Max:  ${report.scoreDistributions.answerableTopScores.max.toFixed(4)}`);
  console.log(`  Mean: ${report.scoreDistributions.answerableTopScores.mean.toFixed(4)}`);
  console.log(`  P50:  ${report.scoreDistributions.answerableTopScores.p50.toFixed(4)}`);
  console.log(`  P95:  ${report.scoreDistributions.answerableTopScores.p95.toFixed(4)}`);

  console.log('\nUnanswerable Top-1 Scores (Distractors / Out-of-Domain):');
  console.log(`  Min:  ${report.scoreDistributions.unanswerableTopScores.min.toFixed(4)}`);
  console.log(`  Max:  ${report.scoreDistributions.unanswerableTopScores.max.toFixed(4)}`);
  console.log(`  Mean: ${report.scoreDistributions.unanswerableTopScores.mean.toFixed(4)}`);
  console.log(`  P50:  ${report.scoreDistributions.unanswerableTopScores.p50.toFixed(4)}`);
  console.log(`  P95:  ${report.scoreDistributions.unanswerableTopScores.p95.toFixed(4)}`);

  console.log('\nSeparation Analysis:');
  console.log(`  Separation Gap (Min Ans - Max Unans): ${report.scoreDistributions.separationGap.toFixed(4)}`);
  console.log(`  Separation Status:                    ${report.scoreDistributions.separationStatus}`);

  // Print Threshold Sweep Table
  console.log('\n================================================================');
  console.log('Threshold Sensitivity Sweep:');
  console.log('================================================================');
  console.log(
    'Threshold'.padEnd(12),
    'HitRate@3'.padEnd(12),
    'MRR'.padEnd(10),
    'UnansAcc'.padEnd(12),
    'FP (Unans)'.padEnd(14),
    'FN (Ans)'
  );
  console.log('-'.repeat(70));
  for (const sweep of report.thresholdSweep) {
    console.log(
      sweep.threshold.toFixed(2).padEnd(12),
      `${(sweep.hitRateAt3 * 100).toFixed(1)}%`.padEnd(12),
      sweep.mrr.toFixed(4).padEnd(10),
      `${(sweep.unanswerableAccuracy * 100).toFixed(1)}%`.padEnd(12),
      String(sweep.falsePositivesCount).padEnd(14),
      String(sweep.falseNegativesCount)
    );
  }

  // Print Latency Diagnostics
  console.log('\n================================================================');
  console.log('Latency Profiling (Measured Directly at Provider Boundaries):');
  console.log('================================================================');
  console.log(`  Total End-to-End Mean:        ${report.latency.totalRetrieval.meanMs.toFixed(1)} ms`);
  console.log(`  Total End-to-End P50:         ${report.latency.totalRetrieval.p50Ms.toFixed(1)} ms`);
  console.log(`  Total End-to-End P95:         ${report.latency.totalRetrieval.p95Ms.toFixed(1)} ms`);
  console.log('  Component Averages:');
  console.log(`    - Workers AI Embedding:     ${report.latency.componentBreakdown.embeddingMeanMs.toFixed(1)} ms`);
  console.log(`    - Vectorize Nearest-Neighbor: ${report.latency.componentBreakdown.vectorizeMeanMs.toFixed(1)} ms`);
  console.log(`    - D1 SQL Relational Hydration: ${report.latency.componentBreakdown.hydrationMeanMs.toFixed(1)} ms`);
  console.log(`    - In-Memory Context Prep:   ${report.latency.componentBreakdown.contextMeanMs.toFixed(1)} ms`);
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('Live evaluation failed:', err);
  process.exit(1);
});
