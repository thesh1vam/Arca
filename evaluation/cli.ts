/**
 * Arca RAG Evaluation Benchmark CLI (Phase 10.1)
 *
 * Reproducible command-line runner for the Arca RAG evaluation dataset.
 * Executes queries against the deterministic corpus fixture, validates schema,
 * evaluates across multiple similarity score thresholds (0.15, 0.24, 0.50),
 * outputs a query-level audit table, and exports the full machine-readable artifact
 * to knowledge/eval-results-v1.json.
 *
 * Usage:
 *   npm run eval:baseline
 *   or: node --experimental-strip-types evaluation/cli.ts
 */

import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runEvaluation } from './harness.ts'
import { ARCA_EVALUATION_DATASET } from './dataset.ts'

async function main(): Promise<void> {
  console.log('================================================================');
  console.log('Arca Phase 10.1: Deterministic Retrieval Evaluation Benchmark');
  console.log('Corpus: 16 Chunks across 4 Approved Landmark Technical Documents');
  console.log('Dataset: 40 Queries (35 Answerable, 5 Unanswerable)');
  console.log('================================================================\n');

  // 1. Primary Baseline Run at Calibrated minScore: 0.24
  console.log('Executing Baseline Evaluation at calibrated minScore = 0.24, topK = 3...');
  const baselineReport = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.24,
    environment: 'deterministic-fixture',
  });

  // 2. Threshold Sensitivity Runs
  console.log('Executing Sensitivity Runs at minScore = 0.15 and 0.50...');
  const permissiveReport = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.15,
    environment: 'deterministic-fixture',
  });

  const productionDefaultReport = await runEvaluation({
    dataset: ARCA_EVALUATION_DATASET,
    topK: 3,
    minScore: 0.50,
    environment: 'deterministic-fixture',
  });

  // 3. Assemble Complete Query-Level Export Artifact
  const completeArtifact = {
    metadata: {
      generatedAt: new Date().toISOString(),
      datasetName: ARCA_EVALUATION_DATASET.name,
      datasetVersion: ARCA_EVALUATION_DATASET.version,
      description: ARCA_EVALUATION_DATASET.description,
      evaluator: 'DeterministicCorpusRetriever (TF-IDF 768-dim in-memory fixture)',
      productionParityDisclaimer:
        'This artifact reflects offline in-memory lexical matching over 16 chunks. It does not measure dense neural embeddings, live Vectorize index performance, or generation model abstention.',
    },
    corpusSummary: ARCA_EVALUATION_DATASET.corpusSummary,
    thresholdComparison: {
      threshold_0_15: {
        minScore: 0.15,
        hitRateAt3: permissiveReport.metrics.hitRateAtK,
        mrr: permissiveReport.metrics.mrr,
        unanswerableAccuracy: permissiveReport.metrics.unanswerableAccuracy,
        falsePositivesCount: permissiveReport.failures.length,
      },
      threshold_0_24: {
        minScore: 0.24,
        hitRateAt3: baselineReport.metrics.hitRateAtK,
        mrr: baselineReport.metrics.mrr,
        unanswerableAccuracy: baselineReport.metrics.unanswerableAccuracy,
        failuresCount: baselineReport.failures.length,
      },
      threshold_0_50: {
        minScore: 0.50,
        hitRateAt3: productionDefaultReport.metrics.hitRateAtK,
        mrr: productionDefaultReport.metrics.mrr,
        unanswerableAccuracy: productionDefaultReport.metrics.unanswerableAccuracy,
        failuresCount: productionDefaultReport.failures.length,
      },
    },
    baselineMetrics: baselineReport.metrics,
    queryLevelResults: baselineReport.queryResults.map((q) => {
      const querySpec = ARCA_EVALUATION_DATASET.queries.find((spec) => spec.id === q.queryId);
      return {
        queryId: q.queryId,
        query: q.query,
        category: q.category,
        intent: q.intent,
        isUnanswerable: q.isUnanswerable,
        targetDomain: querySpec?.targetDomain ?? '',
        rationale: querySpec?.rationale ?? '',
        ambiguityNotes: querySpec?.ambiguityNotes ?? null,
        expectedChunkIds: q.expectedChunkIds,
        retrievedChunkIds: q.retrievedChunkIds,
        retrievedScores: q.retrievedScores,
        firstRelevantRank: q.firstRelevantRank,
        hitAt3: q.hitAtK,
        reciprocalRank: q.reciprocalRank,
        executionTimeMs: q.executionTimeMs,
      };
    }),
  };

  // 4. Save Artifact
  const outputPath = resolve(process.cwd(), 'knowledge', 'eval-results-v1.json');
  writeFileSync(outputPath, JSON.stringify(completeArtifact, null, 2), 'utf-8');
  console.log(`\nComplete query-level artifact exported to: ${outputPath}`);

  // 5. Output Query-Level Summary Table
  console.log('\n================================================================');
  console.log('Query-Level Verification Table (minScore: 0.24, topK: 3)');
  console.log('================================================================');
  console.log(
    'ID'.padEnd(9),
    'Category'.padEnd(23),
    'Ans?'.padEnd(6),
    'Hit@3'.padEnd(7),
    'Rank'.padEnd(6),
    'RR'.padEnd(6),
    'TopScore'.padEnd(10),
    'Top Retrieved Chunk'
  );
  console.log('-'.repeat(95));

  for (const q of completeArtifact.queryLevelResults) {
    const ansStr = q.isUnanswerable ? 'No' : 'Yes';
    const hitStr = q.isUnanswerable ? (q.retrievedChunkIds.length === 0 ? 'TN' : 'FP') : (q.hitAt3 ? 'Hit' : 'Miss');
    const rankStr = q.firstRelevantRank ? String(q.firstRelevantRank) : '-';
    const rrStr = q.reciprocalRank ? q.reciprocalRank.toFixed(2) : '0.00';
    const topScoreStr = q.retrievedScores[0] ? q.retrievedScores[0].toFixed(3) : '-';
    const topRetChunk = q.retrievedChunkIds[0] ? q.retrievedChunkIds[0].slice(0, 32) : '(none)';

    console.log(
      q.queryId.padEnd(9),
      q.category.padEnd(23),
      ansStr.padEnd(6),
      hitStr.padEnd(7),
      rankStr.padEnd(6),
      rrStr.padEnd(6),
      topScoreStr.padEnd(10),
      topRetChunk
    );
  }

  console.log('================================================================');
  console.log('Summary Statistics (Calibrated minScore = 0.24):');
  console.log(`  Total Queries:                 ${baselineReport.metrics.totalQueries}`);
  console.log(`  Answerable Queries:            ${baselineReport.metrics.answerableQueries}`);
  console.log(`  Unanswerable Queries:          ${baselineReport.metrics.unanswerableQueries}`);
  console.log(`  Hit Rate@3 (Answerable):       ${(baselineReport.metrics.hitRateAtK * 100).toFixed(1)}%`);
  console.log(`  MRR (Answerable):              ${baselineReport.metrics.mrr.toFixed(4)}`);
  console.log(`  Unanswerable True Negatives:   ${baselineReport.metrics.unanswerableTrueNegatives} / 5 (${(baselineReport.metrics.unanswerableAccuracy * 100).toFixed(1)}%)`);
  console.log(`  Mean Offline Latency:          ${baselineReport.metrics.latency.meanMs.toFixed(2)} ms (in-process JS arithmetic)`);
  console.log('================================================================\n');
}

main().catch((err) => {
  console.error('Evaluation run failed:', err);
  process.exit(1);
});
