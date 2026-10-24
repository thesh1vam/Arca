/**
 * Arca Evaluation Runtime Validation Schemas (Phase 10.1)
 *
 * Runtime Zod schemas validating evaluation dataset structure, query specs,
 * metric definitions, and report payloads.
 */

import { z } from 'zod'
import type {
  AggregateMetrics,
  CategoryMetricSummary,
  EvaluationReport,
  EvalDataset,
  EvalQuery,
  EvalQueryCategory,
  EvalQueryIntent,
  QueryEvalResult,
} from '../evaluation/types.ts'

export const evalQueryCategorySchema: z.ZodType<EvalQueryCategory> = z.enum([
  'partitioning',
  'replication',
  'consensus',
  'storage',
  'messaging',
  'caching_networking',
  'architecture_patterns',
  'unanswerable',
])

export const evalQueryIntentSchema: z.ZodType<EvalQueryIntent> = z.enum([
  'factual',
  'design_tradeoff',
  'unanswerable',
])

const chunkIdRegex = /^chk-[a-z0-9-]+$/

/**
 * Validates a single evaluation query.
 * Enforces that unanswerable queries have empty expectedChunkIds and vice-versa.
 */
export const evalQuerySchema: z.ZodType<EvalQuery> = z
  .object({
    id: z.string().min(1, 'Query ID cannot be empty'),
    query: z.string().trim().min(5, 'Query must be at least 5 characters').max(1000),
    category: evalQueryCategorySchema,
    intent: evalQueryIntentSchema,
    targetDomain: z.string().min(1),
    expectedChunkIds: z.array(
      z.string().regex(chunkIdRegex, 'Chunk ID must match standard format chk-...')
    ),
    isUnanswerable: z.boolean(),
    ambiguityNotes: z.string().optional(),
    rationale: z.string().min(5, 'Rationale must be at least 5 characters'),
  })
  .refine(
    (data) => {
      if (data.isUnanswerable) {
        return data.expectedChunkIds.length === 0
      }
      return data.expectedChunkIds.length > 0
    },
    {
      message:
        'Unanswerable queries must have empty expectedChunkIds; answerable queries must have at least one expectedChunkId.',
      path: ['expectedChunkIds'],
    }
  )

export const evalDatasetSchema: z.ZodType<EvalDataset> = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().min(1),
  corpusSummary: z.object({
    documentsCount: z.number().int().min(1),
    chunksCount: z.number().int().min(1),
    chunkIds: z.array(z.string().regex(chunkIdRegex)),
  }),
  queries: z.array(evalQuerySchema).min(1),
})

export const queryEvalResultSchema: z.ZodType<QueryEvalResult> = z.object({
  queryId: z.string(),
  query: z.string(),
  category: evalQueryCategorySchema,
  intent: evalQueryIntentSchema,
  isUnanswerable: z.boolean(),
  expectedChunkIds: z.array(z.string()),
  retrievedChunkIds: z.array(z.string()),
  retrievedScores: z.array(z.number()),
  firstRelevantRank: z.number().int().min(1).nullable(),
  hitAtK: z.boolean(),
  reciprocalRank: z.number().min(0).max(1),
  executionTimeMs: z.number().min(0),
})

export const categoryMetricSummarySchema: z.ZodType<CategoryMetricSummary> = z.object({
  total: z.number().int().min(0),
  answerable: z.number().int().min(0),
  hitRateAtK: z.number().min(0).max(1),
  mrr: z.number().min(0).max(1),
})

export const aggregateMetricsSchema: z.ZodType<AggregateMetrics> = z.object({
  totalQueries: z.number().int().min(0),
  answerableQueries: z.number().int().min(0),
  unanswerableQueries: z.number().int().min(0),
  k: z.number().int().min(1),
  hitRateAtK: z.number().min(0).max(1),
  mrr: z.number().min(0).max(1),
  unanswerableTrueNegatives: z.number().int().min(0),
  unanswerableAccuracy: z.number().min(0).max(1),
  categoryBreakdown: z.record(z.string(), categoryMetricSummarySchema),
  intentBreakdown: z.record(z.string(), categoryMetricSummarySchema),
  latency: z.object({
    meanMs: z.number().min(0),
    minMs: z.number().min(0),
    maxMs: z.number().min(0),
    p50Ms: z.number().min(0),
    p95Ms: z.number().min(0),
  }),
})

export const evaluationReportSchema: z.ZodType<EvaluationReport> = z.object({
  metadata: z.object({
    timestamp: z.string(),
    datasetName: z.string(),
    datasetVersion: z.string(),
    environment: z.enum(['deterministic-fixture', 'cloudflare-live']),
    retrieverConfig: z.object({
      topK: z.number().int().min(1),
      minScore: z.number().min(0).max(1),
    }),
  }),
  corpusSummary: z.object({
    documentsCount: z.number().int().min(1),
    chunksCount: z.number().int().min(1),
  }),
  metrics: aggregateMetricsSchema,
  failures: z.array(
    z.object({
      queryId: z.string(),
      query: z.string(),
      expectedChunkIds: z.array(z.string()),
      retrievedChunkIds: z.array(z.string()),
      issue: z.string(),
    })
  ),
  queryResults: z.array(queryEvalResultSchema),
})
