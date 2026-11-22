/**
 * Arca Administrative Ingestion CLI (Phase 4)
 *
 * Command-line entry point for executing controlled, zero-cost knowledge ingestion.
 *
 * Usage:
 *   node --experimental-strip-types ingestion/cli.ts [--dry-run] [--live] [--source <id>] [--force]
 *
 * Flags:
 *   --dry-run       Execute simulated ingestion without network calls (default when credentials absent)
 *   --live          Execute against live Cloudflare Workers AI, Vectorize, and D1 (requires env vars)
 *   --source <id>   Restrict ingestion to a specific catalogue source ID
 *   --force         Force re-embedding and skip content-hash deduplication
 */

import { ARCA_KNOWLEDGE_MAP } from '../knowledge/catalogue.ts'
import {
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL,
  loadIngestionConfig,
  validateIngestionConfig,
} from './config.ts'
import { checkSourceEligibility } from './eligibility.ts'
import {
  MockEmbeddingProvider,
  WorkersAIEmbeddingProvider,
} from './embeddings.ts'
import { runIngestionPipeline } from './pipeline.ts'
import { ARCA_APPROVED_SEEDS } from './seeds.ts'
import {
  CloudflareStorageProvider,
  DryRunStorageProvider,
} from './storage.ts'
import type { IngestionRunSummary } from './types.ts'

export async function runCli(args: readonly string[]): Promise<number> {
  const isLive = args.includes('--live')
  const isForce = args.includes('--force')
  const dryRun = !isLive || args.includes('--dry-run')

  const sourceIdx = args.indexOf('--source')
  let targetSourceId: string | undefined
  if (sourceIdx !== -1) {
    targetSourceId = args[sourceIdx + 1]
    if (!targetSourceId || targetSourceId.startsWith('--')) {
      console.error('Error: Flag --source requires a valid catalogue source ID argument.')
      return 1
    }
    if (!ARCA_KNOWLEDGE_MAP[targetSourceId]) {
      console.error(`Error: Unknown source ID "${targetSourceId}". Must be an ID from ARCA_KNOWLEDGE_CATALOGUE.`)
      return 1
    }
    const isSeed = ARCA_APPROVED_SEEDS.some((s) => s.sourceId === targetSourceId)
    const eligibility = checkSourceEligibility(targetSourceId, { isLocalSeedProvided: isSeed })
    if (eligibility.status === 'rejected') {
      console.error(`Error: Source "${targetSourceId}" is ineligible for ingestion: ${eligibility.reason}`)
      return 1
    }
  }

  console.log('================================================================')
  console.log('ARCA RAG INGESTION PIPELINE (PHASE 4)')
  console.log('================================================================')
  console.log(`Execution Mode : ${dryRun ? 'DRY-RUN (zero-cost simulated)' : 'LIVE (Cloudflare)'}`)
  console.log(`Embedding Model: ${DEFAULT_EMBEDDING_MODEL} (${DEFAULT_EMBEDDING_DIMENSIONS} dims)`)
  if (targetSourceId) {
    console.log(`Target Source  : ${targetSourceId}`)
  }
  console.log('----------------------------------------------------------------')

  const config = loadIngestionConfig({ dryRun })
  const validation = validateIngestionConfig(config)

  if (!validation.valid) {
    console.error('Configuration Validation Failed:')
    for (const err of validation.errors) {
      console.error(`  - ${err}`)
    }
    return 1
  }

  // Select providers based on execution mode
  const embeddingProvider = dryRun
    ? new MockEmbeddingProvider({
        modelId: config.embeddingModel,
        dimensions: config.embeddingDimensions,
      })
    : new WorkersAIEmbeddingProvider({
        accountId: config.accountId ?? '',
        apiToken: config.apiToken ?? '',
        modelId: config.embeddingModel,
        dimensions: config.embeddingDimensions,
        batchSize: config.embeddingBatchSize,
        throttleDelayMs: config.throttleDelayMs,
        maxRetries: config.maxRetries,
      })

  const storageProvider = dryRun
    ? new DryRunStorageProvider()
    : new CloudflareStorageProvider({
        accountId: config.accountId ?? '',
        apiToken: config.apiToken ?? '',
        d1DatabaseId: config.d1DatabaseId ?? '',
        vectorizeIndexName: config.vectorizeIndexName,
      })

  const isCleanup = args.includes('--cleanup') || args.includes('--prune-orphans')
  if (isCleanup) {
    console.log('Starting orphaned chunks and vectors cleanup...')
    if (storageProvider.pruneOrphanedChunks) {
      const res = await storageProvider.pruneOrphanedChunks()
      console.log(`Orphan cleanup completed. Pruned ${res.prunedChunks} orphaned chunks/vectors.`)
    } else {
      console.log('Cleanup not supported by selected storage provider.')
    }
    return 0
  }

  console.log('Starting ingestion pipeline execution...')

  let summary: IngestionRunSummary
  try {
    summary = await runIngestionPipeline({
      config,
      embeddingProvider,
      storageProvider,
      targetSourceIds: targetSourceId ? [targetSourceId] : undefined,
      forceReindex: isForce,
    })
  } catch (fatalErr) {
    console.error(`\nFatal Ingestion Failure: ${fatalErr instanceof Error ? fatalErr.message : String(fatalErr)}`)
    return 1
  }

  console.log('\n================================================================')
  console.log('INGESTION EXECUTION SUMMARY')
  console.log('================================================================')
  console.log(`Mode                    : ${summary.dryRun ? 'DRY-RUN (Simulated / No Remote Writes)' : 'LIVE (Cloudflare Production Services)'}`)
  console.log(`Sources Evaluated       : ${summary.totalSourcesEvaluated}`)
  console.log(`Eligible Sources        : ${summary.eligibleSources}`)
  console.log(`Skipped Sources         : ${summary.skippedSources}`)
  console.log(`Rejected Sources        : ${summary.rejectedSources}`)
  console.log(`Documents Parsed        : ${summary.documentsParsed}`)
  console.log(`Chunks Created          : ${summary.chunksCreated}`)
  console.log(`Chunks Deduplicated     : ${summary.chunksDeduplicated}`)
  console.log(`Stale Chunks Pruned     : ${summary.staleChunksPruned}`)
  if (summary.dryRun) {
    console.log(`Simulated Embeddings    : ${summary.simulatedEmbeddingsGenerated} (0 remote API calls)`)
    console.log(`Planned D1 Records      : ${summary.d1RecordsPlanned} (0 database writes)`)
    console.log(`Planned Vector Records  : ${summary.vectorizeRecordsPlanned} (0 vector mutations)`)
  } else {
    console.log(`Live Embeddings Gen     : ${summary.liveEmbeddingsGenerated} (Workers AI)`)
    console.log(`D1 Records Written      : ${summary.d1RecordsWritten} (Cloudflare D1)`)
    console.log(`Vectorize Records Stored: ${summary.vectorizeRecordsStored} (Cloudflare Vectorize)`)
  }
  console.log(`Execution Duration      : ${summary.durationMs}ms`)

  if (summary.errors.length > 0) {
    console.log('----------------------------------------------------------------')
    console.log(`Encountered Errors (${summary.errors.length}):`)
    for (const err of summary.errors) {
      console.log(`  [${err.sourceId}] Stage: ${err.stage} -> ${err.message}`)
    }
  }

  console.log('================================================================\n')
  return summary.errors.length > 0 ? 1 : 0
}

// Execute when invoked directly
const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  (process.argv[1].endsWith('cli.ts') || process.argv[1].endsWith('cli.js'))

if (isDirectRun) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exit(code)
  })
}
