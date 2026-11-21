/**
 * Arca Ingestion Pipeline Orchestrator (Phase 4)
 *
 * Coordinates the full offline ingestion workflow:
 * 1. Eligibility gate check (Source Quality Policy compliance)
 * 2. Structure-aware parsing and text normalization
 * 3. Heading-preserving chunking with context overlap
 * 4. Content-hash deduplication (skips unchanged chunks)
 * 5. Bounded batch embedding generation
 * 6. Atomic persistence across Cloudflare D1 and Vectorize with status tracking
 * 7. Comprehensive bounded summary reporting with explicit dry-run distinction
 */

import { ARCA_KNOWLEDGE_MAP } from '../knowledge/catalogue.ts'
import type { DocumentMetadata } from '../knowledge/types.ts'
import { chunkDocument } from './chunker.ts'
import type { IngestionConfig } from './config.ts'
import { checkSourceEligibility } from './eligibility.ts'
import type { EmbeddingProvider } from './embeddings.ts'
import {
  IngestionLeaseManager,
  MemoryIngestionLeaseProvider,
} from './lease.ts'
import { logEmbeddingTelemetry } from '../observability/telemetry.ts'
import { parseSourceDocument } from './parser.ts'
import { ARCA_APPROVED_SEEDS } from './seeds.ts'
import type { KnowledgeStorageProvider } from './storage.ts'
import type {
  IngestionChunk,
  IngestionRunSummary,
  ParsedDocument,
  RawSourceInput,
} from './types.ts'

export interface PipelineExecutionOptions {
  readonly config: IngestionConfig
  readonly embeddingProvider: EmbeddingProvider
  readonly storageProvider: KnowledgeStorageProvider
  readonly sourceInputs?: readonly RawSourceInput[]
  readonly targetSourceIds?: readonly string[]
  readonly forceReindex?: boolean
  readonly leaseManager?: IngestionLeaseManager
}

/**
 * Runs the end-to-end ingestion pipeline.
 */
export async function runIngestionPipeline(
  options: PipelineExecutionOptions
): Promise<IngestionRunSummary> {
  const startTime = Date.now()
  const { config, embeddingProvider, storageProvider } = options

  const availableInputs = options.sourceInputs ?? ARCA_APPROVED_SEEDS
  const inputsBySourceId = new Map<string, RawSourceInput>()
  for (const input of availableInputs) {
    inputsBySourceId.set(input.sourceId, input)
  }

  // Determine sources to evaluate
  const candidateSourceIds =
    options.targetSourceIds && options.targetSourceIds.length > 0
      ? options.targetSourceIds
      : Object.keys(ARCA_KNOWLEDGE_MAP)

  let eligibleSources = 0
  let skippedSources = 0
  let rejectedSources = 0
  let documentsParsed = 0
  let chunksCreated = 0
  let chunksDeduplicated = 0
  let liveEmbeddingsGenerated = 0
  let simulatedEmbeddingsGenerated = 0
  let d1RecordsWritten = 0
  let d1RecordsPlanned = 0
  let vectorizeRecordsStored = 0
  let vectorizeRecordsPlanned = 0
  let staleChunksPruned = 0
  let lastMutationId: string | undefined
  const confirmedMutationIds: string[] = []
  const errors: Array<{ sourceId: string; stage: string; message: string }> = []

  let activeLeaseManager = options.leaseManager
  if (!activeLeaseManager) {
    if (
      !config.dryRun &&
      'createLeaseProvider' in storageProvider &&
      typeof storageProvider.createLeaseProvider === 'function'
    ) {
      activeLeaseManager = new IngestionLeaseManager({
        provider: (storageProvider as { createLeaseProvider: () => unknown }).createLeaseProvider() as unknown as import('./lease.ts').IngestionLeaseProvider,
      })
    } else if (config.dryRun) {
      activeLeaseManager = new IngestionLeaseManager({
        provider: new MemoryIngestionLeaseProvider(),
      })
    }
  }

  if (activeLeaseManager) {
    await activeLeaseManager.start()
    if (
      'setLeaseManager' in storageProvider &&
      typeof storageProvider.setLeaseManager === 'function'
    ) {
      storageProvider.setLeaseManager(activeLeaseManager)
    }
  }

  try {
    for (const sourceId of candidateSourceIds) {
    const rawInput = inputsBySourceId.get(sourceId)
    const isLocalSeedProvided = Boolean(rawInput)

    // Stage 1: Eligibility & Safety Gate
    const eligibility = checkSourceEligibility(sourceId, { isLocalSeedProvided })
    if (eligibility.status === 'rejected') {
      rejectedSources++
      continue
    }
    if (eligibility.status === 'skipped') {
      skippedSources++
      continue
    }
    eligibleSources++

    // If source is eligible but no content is supplied, record as skipped candidate
    if (!rawInput) {
      skippedSources++
      continue
    }

    try {
      // Stage 2: Parsing & Normalization
      let parsedDoc: ParsedDocument
      try {
        parsedDoc = parseSourceDocument(rawInput)
        documentsParsed++
      } catch (err) {
        errors.push({
          sourceId,
          stage: 'parsing',
          message: err instanceof Error ? err.message : String(err),
        })
        continue
      }

      // Stage 3: Structure-Aware Chunking (Canonical Bounds)
      const documentChunks = chunkDocument(parsedDoc, {
        maxCharsPerChunk: config.targetChunkTokens * 4,
        overlapChars: config.chunkOverlapTokens * 4,
        minChunkChars: 100,
      })
      chunksCreated += documentChunks.length

      if (documentChunks.length === 0) {
        continue
      }

      // Stage 4: Cross-Store Reconciliation (D1 + Vectorize)
      let chunksToEmbed: IngestionChunk[] = documentChunks
      let chunksToUpsertExisting: Array<{ chunk: IngestionChunk; vector: readonly number[] }> = []

      if (!options.forceReindex) {
        const reconciliation = await storageProvider.reconcileChunks(documentChunks)
        chunksDeduplicated += reconciliation.fullyConsistentChunkIds.size
        chunksToEmbed = [...reconciliation.chunksNeedingEmbedding]
        chunksToUpsertExisting = reconciliation.chunksWithExistingVectors.map((r) => ({
          chunk: r.chunk,
          vector: r.vector,
        }))
      }

      // Stage 5: Bounded Embedding Generation
      let newlyGeneratedVectors: readonly (readonly number[])[] = []
      if (chunksToEmbed.length > 0) {
        const textPayloads = chunksToEmbed.map((c) => c.content)
        const totalCharCount = textPayloads.reduce((sum, text) => sum + text.length, 0)
        const estimatedEmbeddingTokens = Math.ceil(totalCharCount / 4)
        logEmbeddingTelemetry({
          estimatedEmbeddingTokens,
          embeddingCategory: 'document',
          characterCount: totalCharCount,
          itemCount: textPayloads.length,
          modelId: embeddingProvider.modelId,
        })
        newlyGeneratedVectors = await embeddingProvider.generateEmbeddings(textPayloads)
        if (config.dryRun) {
          simulatedEmbeddingsGenerated += newlyGeneratedVectors.length
        } else {
          liveEmbeddingsGenerated += newlyGeneratedVectors.length
        }
      }

      // Combine newly embedded chunks with chunks whose existing vectors are reused to repair D1 or Vectorize metadata
      const chunksToWrite = [
        ...chunksToEmbed,
        ...chunksToUpsertExisting.map((c) => c.chunk),
      ]
      const vectorsToWrite = [
        ...newlyGeneratedVectors,
        ...chunksToUpsertExisting.map((c) => c.vector),
      ]

      // Stage 6: Persistence to D1 & Vectorize
      const docMetadata: DocumentMetadata = {
        documentId: parsedDoc.documentId,
        sourceId: parsedDoc.sourceId,
        title: parsedDoc.title,
        canonicalUrl: parsedDoc.canonicalUrl,
        publisher: parsedDoc.publisher,
        sourceType: parsedDoc.sourceType,
        topics: parsedDoc.topics,
        licensingTier: parsedDoc.licensingTier,
        contentHash: parsedDoc.contentHash,
        ingestedAt: Date.now(),
      }

      // Initialize document record in 'pending' status
      await storageProvider.saveDocument(docMetadata, 'pending')

      const allDocumentChunkIds = documentChunks.map((c) => c.chunkId)

      if (chunksToWrite.length > 0 && vectorsToWrite.length > 0) {
        const saveResult = await storageProvider.saveChunks(
          parsedDoc.documentId,
          chunksToWrite,
          vectorsToWrite,
          allDocumentChunkIds
        )
        d1RecordsWritten += saveResult.d1Saved
        d1RecordsPlanned += saveResult.d1Planned
        vectorizeRecordsStored += saveResult.vectorizeSaved
        vectorizeRecordsPlanned += saveResult.vectorizePlanned
        staleChunksPruned += saveResult.staleChunksPruned
        if (saveResult.lastMutationId) {
          lastMutationId = saveResult.lastMutationId
        }
        if (saveResult.confirmedMutationIds) {
          confirmedMutationIds.push(...saveResult.confirmedMutationIds)
        }
      } else {
        // All chunks deduplicated; prune any stale chunks and ensure document is marked completed
        const saveResult = await storageProvider.saveChunks(
          parsedDoc.documentId,
          [],
          [],
          allDocumentChunkIds
        )
        staleChunksPruned += saveResult.staleChunksPruned
        if (saveResult.lastMutationId) {
          lastMutationId = saveResult.lastMutationId
        }
        if (saveResult.confirmedMutationIds) {
          confirmedMutationIds.push(...saveResult.confirmedMutationIds)
        }
      }
    } catch (err) {
      errors.push({
        sourceId,
        stage: 'persistence',
        message: err instanceof Error ? err.message : String(err),
      })
    }
  }
  } finally {
    if (activeLeaseManager) {
      try {
        await activeLeaseManager.stop()
      } catch (stopErr) {
        errors.push({
          sourceId: 'global',
          stage: 'lease',
          message: `Ingestion lease release failed during shutdown: ${stopErr instanceof Error ? stopErr.message : String(stopErr)}`,
        })
      }
    }
  }

  const durationMs = Date.now() - startTime

  return {
    totalSourcesEvaluated: candidateSourceIds.length,
    eligibleSources,
    skippedSources,
    rejectedSources,
    documentsParsed,
    chunksCreated,
    chunksDeduplicated,
    liveEmbeddingsGenerated,
    simulatedEmbeddingsGenerated,
    d1RecordsWritten,
    d1RecordsPlanned,
    vectorizeRecordsStored,
    vectorizeRecordsPlanned,
    staleChunksPruned,
    lastMutationId,
    confirmedMutationIds: confirmedMutationIds.length > 0 ? confirmedMutationIds : undefined,
    errors,
    dryRun: config.dryRun,
    durationMs,
  }
}
