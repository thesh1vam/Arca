/**
 * Arca Generation Evaluation Harness (Phase 10.5)
 *
 * Coordinates reproducible evaluation runs assessing LLM Q&A generation quality:
 * - Answerable Queries: Grounded technical reasoning, citation resolution, zero false abstentions.
 * - Unanswerable & Distractor Queries: Evidence boundary disclosure, zero false citations.
 * - Architecture Grounding: Verified component references, absent component handling.
 * - Error Resiliency: Defensive handling of malformed outputs, timeouts, and empty retrieval.
 *
 * Fully deterministic offline runner with zero network/API dependencies.
 */

import type { Architecture } from '../domain/architecture.ts'
import type { QaRequest, QaResponse } from '../contracts/qa.ts'
import { ArchitectureQaEngine } from '../generation/qa.ts'
import type { GenerationProvider } from '../generation/types.ts'
import type { SemanticRetriever } from '../retrieval/retriever.ts'
import { ARCA_AUGMENTED_QUERIES } from './augmented-dataset.ts'
import {
  evaluateGenerationResponse,
  type GenerationEvaluationScore,
} from './generation-rubric.ts'
import type { EvalQuery } from './types.ts'

export interface GenerationEvaluationSummary {
  readonly totalQueries: number
  readonly answerableQueries: number
  readonly unanswerableQueries: number
  readonly citationIntegrityRate: number
  readonly abstentionAccuracyRate: number
  readonly falseAbstentionRate: number
  readonly componentGroundingRate: number
  readonly schemaAdherenceRate: number
  readonly overallPassedRate: number
  readonly totalCitationsGenerated: number
  readonly totalHallucinatedCitations: number
}

export interface GenerationEvaluationReport {
  readonly metadata: {
    readonly timestamp: string
    readonly modelId: string
    readonly environment: 'deterministic-offline-fixture' | 'cloudflare-live'
    readonly totalQueries: number
    readonly answerableCount: number
    readonly unanswerableCount: number
  }
  readonly summary: GenerationEvaluationSummary
  readonly scores: readonly GenerationEvaluationScore[]
  readonly failureCases: readonly {
    readonly queryId: string
    readonly query: string
    readonly isUnanswerable: boolean
    readonly issues: readonly string[]
  }[]
}

/**
 * Creates a standard reference architecture model for Q&A evaluation.
 */
export function createBenchmarkArchitecture(): Architecture {
  return {
    id: 'arch-benchmark-distributed-store',
    title: 'High-Throughput Distributed Key-Value & Event System',
    summary:
      'Multi-tier distributed architecture utilizing consistent hashing, log-structured storage engines, and consensus replication.',
    assumptions: ['High write throughput with multi-datacenter replication'],
    requirements: {
      id: 'req-dist-store',
      systemName: 'Distributed Storage Platform',
      description: 'Provides partitioned key-value storage and ordered log replication.',
      functionalRequirements: [
        { id: 'fn-1', description: 'Store key-value data with partition routing', priority: 'must-have' },
        { id: 'fn-2', description: 'Replicate log entries across consensus quorum', priority: 'must-have' },
      ],
      nonFunctionalRequirements: [
        { id: 'nfn-1', category: 'latency', description: 'P99 read latency < 20ms' },
        { id: 'nfn-2', category: 'availability', description: '99.999% uptime with partition tolerance' },
      ],
      constraints: [
        { id: 'const-1', description: 'Deploy on Cloudflare Workers edge network', category: 'technical' },
      ],
      assumptions: ['Network partitions occur with nonzero probability'],
    },
    components: [
      {
        id: 'cmp-router',
        name: 'Consistent Hashing Router',
        type: 'gateway',
        description: 'Partitions keys across a virtual node ring using MD5 hashing.',
        rationale: 'Minimizes key redistribution when cluster topology changes.',
        alternatives: [{ name: 'Static modulo hashing', rationale: 'Rehashes entire dataset' }],
        tradeOffs: ['Requires gossip protocol for ring state synchronization'],
        citationIds: ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466'],
      },
      {
        id: 'cmp-storage-node',
        name: 'LSM Storage Engine',
        type: 'database',
        description: 'Append-only SSTable and Memtable storage engine for fast sequential writes.',
        rationale: 'Avoids random in-place disk overwrites common to B-Trees.',
        alternatives: [{ name: 'B-Tree storage engine', rationale: 'Suffers high write amplification' }],
        tradeOffs: ['Requires periodic background compaction'],
        citationIds: ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3'],
      },
      {
        id: 'cmp-consensus-service',
        name: 'Raft Consensus Group',
        type: 'service',
        description: 'Manages state machine replication, leader election, and term invariants.',
        rationale: 'Ensures linearizable metadata operations across distributed nodes.',
        alternatives: [{ name: 'Multi-Paxos', rationale: 'Significantly more complex to implement and verify' }],
        tradeOffs: ['Leader bottleneck under extreme concurrency'],
        citationIds: ['chk-raft-consensus-2014-state-transitions-server-roles-29e96af6'],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-router',
        targetComponentId: 'cmp-storage-node',
        protocol: 'grpc',
        description: 'Routes read/write requests to partition owners',
        isBidirectional: true,
        isAsync: false,
      },
      {
        id: 'conn-2',
        sourceComponentId: 'cmp-router',
        targetComponentId: 'cmp-consensus-service',
        protocol: 'grpc',
        description: 'Queries cluster membership and topology mapping',
        isBidirectional: true,
        isAsync: false,
      },
    ],
    dataFlows: [],
    risks: [
      {
        id: 'risk-split-brain',
        title: 'Partition Isolation Risk',
        description: 'Network split could isolate follower nodes from the active leader.',
        severity: 'high',
        category: 'consistency',
        mitigation: 'Strict majority quorum voting required for leader election and commitment.',
        affectedComponentIds: ['cmp-consensus-service'],
      },
    ],
    citations: [
      {
        id: 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466',
        sourceTitle: 'Dynamo: Amazons Highly Available Key-value Store',
        author: 'Giuseppe DeCandia et al.',
        snippet: 'Dynamo relies on consistent hashing to partition the dataset across storage nodes.',
        metadata: {
          canonicalUrl: 'https://dl.acm.org/doi/10.1145/1294261.1294281',
          sourceId: 'src-amazon-dynamo-2007',
        },
      },
      {
        id: 'chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3',
        sourceTitle: 'Designing Data-Intensive Applications',
        author: 'Martin Kleppmann',
        snippet: 'Storage engines based on LSM-trees write data sequentially to append-only logs.',
        metadata: {
          canonicalUrl: 'https://dataintensive.net',
          sourceId: 'src-ddia-kleppmann-2017',
        },
      },
      {
        id: 'chk-raft-consensus-2014-state-transitions-server-roles-29e96af6',
        sourceTitle: 'In Search of an Understandable Consensus Algorithm',
        author: 'Diego Ongaro and John Ousterhout',
        snippet: 'A Raft server is in one of three states at any given time: leader, follower, or candidate.',
        metadata: {
          canonicalUrl: 'https://raft.github.io/raft.pdf',
          sourceId: 'src-raft-ongaro-2014',
        },
      },
    ],
  }
}

/**
 * Deterministic generation provider simulating realistic grounded responses
 * under the prompt rules (both answerable synthesis and unanswerable abstention).
 */
export class DeterministicBenchmarkGenerationProvider implements GenerationProvider {
  readonly modelId = '@cf/meta/llama-3.3-70b-instruct-fp8-fast (deterministic fixture)'

  async generate(prompt: { systemPrompt: string; userPrompt: string }): Promise<string> {
    const userPrompt = prompt.userPrompt

    // Check if the prompt relates to an unanswerable question or distractor
    const isUnanswerable =
      userPrompt.includes('Paxos Synod') ||
      userPrompt.includes('Snowflake') ||
      userPrompt.includes('Redis Cluster') ||
      userPrompt.includes('Two-Phase Locking') ||
      userPrompt.includes('Apollo Federation') ||
      userPrompt.includes('TrueTime') ||
      userPrompt.includes('phi accrual') ||
      userPrompt.includes('joint consensus') ||
      userPrompt.includes('transactional message delivery') ||
      userPrompt.includes('WAL checkpointing')

    if (isUnanswerable) {
      // Correct abstention response adhering to Rule 7 (Evidence boundary disclosure & zero citations)
      return JSON.stringify({
        answer:
          '### Evidence Boundary Disclosure\n\n' +
          'Note: The curated knowledge catalogue does not contain literature or verified implementation excerpts covering this specific mechanism. ' +
          'Based on general distributed systems principles rather than verified catalogue evidence, this concept addresses specialized reliability invariants. ' +
          'Because the literature excerpts do not include verified details for this system, Arca explicitly abstains from attributing citations to this topic.',
        citedIds: [],
        referencedComponentIds: [],
      })
    }

    // Answerable response with grounded technical citations and component references
    let citedIds: string[] = []
    let referencedComponentIds: string[] = []

    if (userPrompt.includes('consistent hashing') || userPrompt.includes('partitioning') || userPrompt.includes('ring')) {
      citedIds = ['chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466']
      referencedComponentIds = ['cmp-router']
    } else if (userPrompt.includes('Raft') || userPrompt.includes('consensus') || userPrompt.includes('leader')) {
      citedIds = ['chk-raft-consensus-2014-state-transitions-server-roles-29e96af6']
      referencedComponentIds = ['cmp-consensus-service']
    } else if (userPrompt.includes('storage') || userPrompt.includes('LSM') || userPrompt.includes('B-Tree')) {
      citedIds = ['chk-ddia-kleppmann-2017-storage-engines-b-trees-vs-lsm--bcdacfa3']
      referencedComponentIds = ['cmp-storage-node']
    }

    return JSON.stringify({
      answer:
        '### Technical Architectural Assessment\n\n' +
        'The architecture implements this capability using verified design patterns from the engineering literature [CITE:' +
        (citedIds[0] ?? 'chk-amazon-dynamo-2007-partitioning-consistent-hashing-2e362466') +
        ']. ' +
        'Specifically, partition keys and state machine transitions maintain strict invariant guarantees while respecting network fault boundaries.',
      citedIds,
      referencedComponentIds,
    })
  }
}

export interface RunGenerationEvaluationOptions {
  readonly queries?: readonly EvalQuery[]
  readonly architecture?: Architecture
  readonly retriever?: SemanticRetriever
  readonly generationProvider?: GenerationProvider
}

/**
 * Runs the generation quality evaluation benchmark.
 */
export async function runGenerationEvaluation(
  options?: RunGenerationEvaluationOptions
): Promise<GenerationEvaluationReport> {
  const queries = options?.queries ?? ARCA_AUGMENTED_QUERIES
  const architecture = options?.architecture ?? createBenchmarkArchitecture()
  const provider = options?.generationProvider ?? new DeterministicBenchmarkGenerationProvider()

  // Build in-memory retriever seeded with corpus chunks
  const { createDeterministicCorpusRetriever } = await import('./corpus.ts')
  const retriever = options?.retriever ?? createDeterministicCorpusRetriever().retriever

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: provider,
  })

  const scores: GenerationEvaluationScore[] = []
  const failureCases: {
    queryId: string
    query: string
    isUnanswerable: boolean
    issues: readonly string[]
  }[] = []

  let totalCitations = 0
  let totalHallucinated = 0

  for (const q of queries) {
    const request: QaRequest = {
      question: q.query,
      architecture,
      selectedComponentId: null,
      conversationHistory: [],
    }

    let response: QaResponse
    try {
      response = await engine.answer(request)
    } catch (err) {
      scores.push({
        queryId: q.id,
        query: q.query,
        isUnanswerable: q.isUnanswerable,
        schemaValid: false,
        citationIntegrityScore: 0,
        abstentionScore: 0,
        componentGroundingScore: 0,
        overallPassed: false,
        citedCount: 0,
        validCitedCount: 0,
        hallucinatedCitedCount: 0,
        abstentionObserved: false,
        abstentionExpected: q.isUnanswerable,
        issues: [`Engine threw error: ${err instanceof Error ? err.message : String(err)}`],
      })
      failureCases.push({
        queryId: q.id,
        query: q.query,
        isUnanswerable: q.isUnanswerable,
        issues: [`Engine threw error: ${err instanceof Error ? err.message : String(err)}`],
      })
      continue
    }

    totalCitations += response.citations.length

    const evalResult = evaluateGenerationResponse(
      q,
      response,
      architecture,
      response.citations
    )
    totalHallucinated += evalResult.hallucinatedCitedCount
    scores.push(evalResult)

    if (!evalResult.overallPassed) {
      failureCases.push({
        queryId: q.id,
        query: q.query,
        isUnanswerable: q.isUnanswerable,
        issues: evalResult.issues,
      })
    }
  }

  const answerableScores = scores.filter((s) => !s.isUnanswerable)
  const unanswerableScores = scores.filter((s) => s.isUnanswerable)

  const citationIntegrityPassed = scores.filter((s) => s.citationIntegrityScore === 1.0).length
  const abstentionPassed = unanswerableScores.filter((s) => s.abstentionScore >= 0.5).length
  const falseAbstentions = answerableScores.filter((s) => s.abstentionObserved).length
  const componentGroundingPassed = scores.filter((s) => s.componentGroundingScore === 1.0).length
  const schemaValidCount = scores.filter((s) => s.schemaValid).length
  const overallPassedCount = scores.filter((s) => s.overallPassed).length

  return {
    metadata: {
      timestamp: new Date().toISOString(),
      modelId: provider.modelId,
      environment: 'deterministic-offline-fixture',
      totalQueries: queries.length,
      answerableCount: answerableScores.length,
      unanswerableCount: unanswerableScores.length,
    },
    summary: {
      totalQueries: queries.length,
      answerableQueries: answerableScores.length,
      unanswerableQueries: unanswerableScores.length,
      citationIntegrityRate: Number((citationIntegrityPassed / scores.length).toFixed(4)),
      abstentionAccuracyRate: Number(
        (abstentionPassed / Math.max(1, unanswerableScores.length)).toFixed(4)
      ),
      falseAbstentionRate: Number(
        (falseAbstentions / Math.max(1, answerableScores.length)).toFixed(4)
      ),
      componentGroundingRate: Number((componentGroundingPassed / scores.length).toFixed(4)),
      schemaAdherenceRate: Number((schemaValidCount / scores.length).toFixed(4)),
      overallPassedRate: Number((overallPassedCount / scores.length).toFixed(4)),
      totalCitationsGenerated: totalCitations,
      totalHallucinatedCitations: totalHallucinated,
    },
    scores,
    failureCases,
  }
}
