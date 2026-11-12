/**
 * Ingestion Pipeline End-to-End Orchestrator Tests (Phase 4)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { loadIngestionConfig } from '../ingestion/config.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import { runIngestionPipeline } from '../ingestion/pipeline.ts'
import { ARCA_APPROVED_SEEDS } from '../ingestion/seeds.ts'
import { DryRunStorageProvider } from '../ingestion/storage.ts'

test('runIngestionPipeline processes approved seed documents end-to-end in dry-run mode', async () => {
  const config = loadIngestionConfig({ dryRun: true })
  const embeddingProvider = new MockEmbeddingProvider()
  const storageProvider = new DryRunStorageProvider()

  const summary = await runIngestionPipeline({
    config,
    embeddingProvider,
    storageProvider,
    sourceInputs: ARCA_APPROVED_SEEDS,
  })

  assert.equal(summary.dryRun, true)
  assert.equal(summary.totalSourcesEvaluated, 15)
  assert.equal(summary.eligibleSources, 15)
  // 10 approved seeds provided
  assert.equal(summary.documentsParsed, 10)
  assert.ok(summary.chunksCreated >= 10)
  // In dry run, live executed operations are 0, and simulated/planned match chunksCreated
  assert.equal(summary.liveEmbeddingsGenerated, 0)
  assert.equal(summary.simulatedEmbeddingsGenerated, summary.chunksCreated)
  assert.equal(summary.d1RecordsWritten, 0)
  assert.equal(summary.d1RecordsPlanned, summary.chunksCreated)
  assert.equal(summary.vectorizeRecordsStored, 0)
  assert.equal(summary.vectorizeRecordsPlanned, summary.chunksCreated)
  assert.equal(summary.errors.length, 0)

  // Verify storage provider accumulated the records
  assert.equal(storageProvider.savedDocuments.length, 10)
  assert.equal(storageProvider.savedChunks.length, summary.chunksCreated)
  assert.equal(storageProvider.savedVectorRecords.length, summary.chunksCreated)
})

test('runIngestionPipeline deduplicates existing chunks on repeat execution', async () => {
  const config = loadIngestionConfig({ dryRun: true })
  const embeddingProvider = new MockEmbeddingProvider()
  const storageProvider = new DryRunStorageProvider()

  const singleSeed = ARCA_APPROVED_SEEDS.filter(
    (s) => s.sourceId === 'src-amazon-dynamo-2007'
  )

  // Run 1: First ingestion
  const summary1 = await runIngestionPipeline({
    config,
    embeddingProvider,
    storageProvider,
    sourceInputs: singleSeed,
    targetSourceIds: ['src-amazon-dynamo-2007'],
  })

  assert.equal(summary1.documentsParsed, 1)
  assert.ok(summary1.chunksCreated > 0)
  assert.equal(summary1.chunksDeduplicated, 0)
  assert.equal(summary1.liveEmbeddingsGenerated, 0)
  assert.equal(summary1.simulatedEmbeddingsGenerated, summary1.chunksCreated)

  // Run 2: Repeat ingestion with identical content
  const summary2 = await runIngestionPipeline({
    config,
    embeddingProvider,
    storageProvider,
    sourceInputs: singleSeed,
    targetSourceIds: ['src-amazon-dynamo-2007'],
  })

  assert.equal(summary2.documentsParsed, 1)
  assert.equal(summary2.chunksCreated, summary1.chunksCreated)
  // All chunks were recognized by hash and skipped from embedding!
  assert.equal(summary2.chunksDeduplicated, summary1.chunksCreated)
  assert.equal(summary2.simulatedEmbeddingsGenerated, 0)
  assert.equal(summary2.liveEmbeddingsGenerated, 0)
})

test('runIngestionPipeline forces reindex when forceReindex is true', async () => {
  const config = loadIngestionConfig({ dryRun: true })
  const embeddingProvider = new MockEmbeddingProvider()
  const storageProvider = new DryRunStorageProvider()

  const singleSeed = ARCA_APPROVED_SEEDS.filter(
    (s) => s.sourceId === 'src-amazon-dynamo-2007'
  )

  // Run 1
  await runIngestionPipeline({
    config,
    embeddingProvider,
    storageProvider,
    sourceInputs: singleSeed,
    targetSourceIds: ['src-amazon-dynamo-2007'],
  })

  // Run 2 with forceReindex: true
  const summaryForce = await runIngestionPipeline({
    config,
    embeddingProvider,
    storageProvider,
    sourceInputs: singleSeed,
    targetSourceIds: ['src-amazon-dynamo-2007'],
    forceReindex: true,
  })

  assert.equal(summaryForce.chunksDeduplicated, 0)
  assert.equal(summaryForce.simulatedEmbeddingsGenerated, summaryForce.chunksCreated)
  assert.equal(summaryForce.liveEmbeddingsGenerated, 0)
})
