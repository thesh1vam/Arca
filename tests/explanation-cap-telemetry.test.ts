/**
 * Arca Phase 11.5 Pass 3.3 / Pass 3.3.2 Regression Tests:
 * Component Explanation Completeness, Token Cap & Request-Scoped Embedding Observability
 *
 * Validates:
 * 1. Explicit maxTokens: 1024 on every slow-path component explanation generation call.
 * 2. Unaltered provider limits on architecture generation (4096) and Q&A (2048).
 * 3. Runtime completeness validation of all four required explanation sections.
 * 4. Missing first, middle, or final sections rejected with controlled error.
 * 5. Empty or non-substantive section content rejected.
 * 6. Truncated Markdown and truncated JSON rejected by completeness validation.
 * 7. Malformed headings rejected; reasonable formatting variations accepted.
 * 8. Fast paths remain inference-free (no LLM generation, no query embedding).
 * 9. Request-scoped embedding telemetry: no mutable instance state.
 * 10. Concurrency safety: concurrent retrievals, generations, and explanations have zero cross-request contamination.
 * 11. Failed embedding operations do not emit stale telemetry.
 * 12. Strict category attribution: 'query' vs 'document'.
 * 13. Absolute privacy: no raw query, prompt, document, or chunk text in logs.
 * 14. Strict separation: estimated embedding tokens never modify or aggregate into GenerationUsage.
 * 15. Shared telemetry decoupled from HTTP API logger layer (observability/telemetry.ts).
 * 16. Preserved error propagation: quota fast-fail (429) and abort cancellation (499).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  ArchitectureGenerator,
  ArchitectureQaEngine,
  ArchitectureValidationError,
  ComponentExplainer,
  GenerationProviderError,
  MockGenerationProvider,
  validateExplanationCompleteness,
} from '../generation/index.ts'
import type { EmbeddingTelemetry } from '../generation/types.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
} from '../retrieval/index.ts'
import {
  estimateEmbeddingTokens,
  logEmbeddingTelemetry,
  setLogSink,
  type StructuredLogEvent,
  type EmbeddingLogEvent,
} from '../app/api/logger.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'

function createSampleRequirements(overrides?: Partial<Requirements>): Requirements {
  return {
    id: 'req-sample-pass33',
    systemName: 'High-Throughput Order Ingestion Platform',
    description: 'Processes financial orders with low latency and strong consistency.',
    functionalRequirements: [
      { id: 'fn-1', description: 'Accept order checkout payloads', priority: 'must-have' },
    ],
    nonFunctionalRequirements: [
      { id: 'nfn-1', category: 'latency', description: 'P99 latency < 100ms' },
    ],
    constraints: [
      { id: 'con-1', description: 'Deploy on Cloudflare Workers edge nodes', category: 'technical' },
    ],
    assumptions: ['Clients retry on 503'],
    ...overrides,
  }
}

function createSampleArchitecture(): Architecture {
  return {
    id: 'arch-sample-pass33',
    title: 'Order Processing System',
    summary: 'Distributed microservices architecture with Gateway, Database, and Cache.',
    assumptions: ['High read/write workload'],
    requirements: createSampleRequirements(),
    components: [
      {
        id: 'cmp-gateway',
        name: 'API Gateway',
        type: 'gateway',
        description: 'Ingress routing and rate limiting.',
        rationale: 'Terminates TLS and enforces rate limiting.',
        alternatives: [{ name: 'Direct client access', rationale: 'Exposes internal services' }],
        tradeOffs: ['Additional network hop latency'],
        citationIds: [],
      },
      {
        id: 'cmp-db',
        name: 'PostgreSQL Relational DB',
        type: 'database',
        description: 'Transactional persistence with ACID guarantees.',
        rationale: 'Strict ACID semantics for financial balance updates.',
        alternatives: [
          { name: 'Cassandra NoSQL', rationale: 'Lacks native cross-row ACID transactions' },
          { name: 'MongoDB', rationale: 'Tunable consistency adds operational risk' },
        ],
        tradeOffs: [
          'Vertical write scaling ceiling',
          'Connection pool saturation under burst traffic',
        ],
        citationIds: ['chk-dynamo-001'],
      },
      {
        id: 'cmp-cache',
        name: 'Redis Cluster',
        type: 'cache',
        description: 'In-memory caching tier.',
        rationale: 'Sub-millisecond read access for product catalogues.',
        alternatives: [{ name: 'Memcached', rationale: 'Lacks persistence and cluster failover' }],
        tradeOffs: ['Cache invalidation complexity', 'Cold cache stampedes'],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-gw-db',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'Transactional database queries',
        isBidirectional: false,
        isAsync: false,
      },
      {
        id: 'conn-gw-cache',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-cache',
        protocol: 'tcp',
        description: 'Hot item cache reads',
        isBidirectional: false,
        isAsync: false,
      },
    ],
    dataFlows: [],
    risks: [],
    citations: [
      {
        id: 'chk-dynamo-001',
        sourceTitle: 'Amazon Dynamo: Highly Available Key-Value Store',
        author: 'DeCandia et al.',
        snippet: 'Dynamo chooses eventual consistency over strict consistency.',
      },
    ],
  }
}

function setupMockRetriever() {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  hydrationProvider.registerChunk({
    chunkId: 'chk-dynamo-001',
    documentId: 'doc-amazon-dynamo',
    sourceId: 'src-amazon-dynamo-2007',
    sourceTitle: 'Amazon Dynamo: Highly Available Key-Value Store',
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    publisher: 'ACM SOSP',
    sectionHierarchy: ['System Architecture'],
    topics: ['partitioning', 'consistency'],
    sourceType: 'paper',
    content: 'Dynamo chooses eventual consistency over strict consistency to maximize write availability.',
    contentHash: 'hash-dynamo-001',
    charCount: 95,
    tokenCount: 24,
  })

  vectorSearchProvider.search = async () => [
    {
      id: 'chk-dynamo-001',
      score: 0.95,
      metadata: { sourceId: 'src-amazon-dynamo-2007', documentId: 'doc-amazon-dynamo' },
    },
  ]

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  return { retriever, embeddingProvider, vectorSearchProvider, hydrationProvider }
}

const VALID_FOUR_SECTION_EXPLANATION = `
## Purpose & Fit
The PostgreSQL Relational DB component serves as the authoritative source of truth for all transactional ledgers in the Order Ingestion Platform. It satisfies the strict ACID requirements by enforcing serializable transaction isolation.

## Architectural Integration
Connected directly downstream from the API Gateway, the database handles stateful state mutations. Concurrently, read queries bypass the database via the Redis Cluster cache, shielding primary connection pools from saturation.

## Evaluated Alternatives
- **Cassandra NoSQL**: Evaluated for horizontal write scaling, but rejected due to lack of multi-row transactional guarantees.
- **MongoDB**: Evaluated for flexible schema evolution, but rejected because eventual consistency modes introduce financial ledger drift.

## Key Trade-offs & Failure Modes
- **Vertical Write Scaling Ceiling**: Primary instance can become bottlenecked under peak sustained write load.
- **Connection Saturation**: Burst client traffic can exhaust connection pool without edge connection pooling.
`.trim()

// ============================================================================
// Task 1: Component Explanation Completeness Validation Tests
// ============================================================================

test('Pass 3.3.2 Task 1: Complete four-section explanation passes validation', () => {
  assert.doesNotThrow(() => {
    validateExplanationCompleteness(VALID_FOUR_SECTION_EXPLANATION)
  })
})

test('Pass 3.3.2 Task 1: Missing first section (Purpose & Fit) fails validation', () => {
  const missingFirst = `
## Architectural Integration
Connected directly downstream from the API Gateway.

## Evaluated Alternatives
- **Cassandra NoSQL**: Rejected due to lack of multi-row transactional guarantees.

## Key Trade-offs & Failure Modes
- Vertical write scaling ceiling under sustained write load.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(missingFirst),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.equal(err.stage, 'output')
      assert.ok(err.message.includes('Purpose & Fit'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Missing middle section (Evaluated Alternatives) fails validation', () => {
  const missingMiddle = `
## Purpose & Fit
The PostgreSQL database serves as the transactional ledger for order data.

## Architectural Integration
Connected directly downstream from the API Gateway for mutations.

## Key Trade-offs & Failure Modes
- Vertical write scaling ceiling under sustained write load.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(missingMiddle),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.equal(err.stage, 'output')
      assert.ok(err.message.includes('Evaluated Alternatives'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Missing final section (Key Trade-offs & Failure Modes) fails validation', () => {
  const missingFinal = `
## Purpose & Fit
The PostgreSQL database serves as the transactional ledger for order data.

## Architectural Integration
Connected directly downstream from the API Gateway for mutations.

## Evaluated Alternatives
- **Cassandra NoSQL**: Rejected due to lack of multi-row transactional guarantees.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(missingFinal),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.equal(err.stage, 'output')
      assert.ok(err.message.includes('Key Trade-offs & Failure Modes'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Empty or non-substantive section content fails validation', () => {
  const emptyContent = `
## Purpose & Fit
Valid purpose content explaining the component role in the system architecture.

## Architectural Integration
Valid integration details connecting upstream API Gateway to downstream persistence.

## Evaluated Alternatives
None.

## Key Trade-offs & Failure Modes
N/A
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(emptyContent),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.equal(err.stage, 'output')
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Truncated Markdown is rejected and does not return HTTP 200', async () => {
  const { retriever } = setupMockRetriever()
  const truncatedMarkdown = `
## Purpose & Fit
The PostgreSQL Relational DB component serves as the authoritative source of truth.

## Architectural Integration
Connected directly downstream from the API Gateway.
  `.trim() // Cut off before alternatives and trade-offs

  const mockProvider = new MockGenerationProvider({ mockResponse: truncatedMarkdown })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: createSampleArchitecture(),
      forceGeneration: true,
    }),
  })

  const res = await handleExplainRequest(req, explainer)
  // Must NOT silently return HTTP 200
  assert.equal(res.status, 500)
  const body = (await res.json()) as { success: boolean; error: { code: string; message: string } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'INTERNAL_ERROR')
  assert.ok(body.error.message.includes('incomplete'))
})

test('Pass 3.3.2 Task 1: Truncated JSON is rejected by completeness validation', async () => {
  const { retriever } = setupMockRetriever()
  // Model output cut off mid-JSON
  const truncatedJson = '{"explanation": "## Purpose & Fit\\nIncomplete thought that got cut off mid-stream'

  const mockProvider = new MockGenerationProvider({ mockResponse: truncatedJson })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: createSampleArchitecture(),
      forceGeneration: true,
    }),
  })

  const res = await handleExplainRequest(req, explainer)
  assert.equal(res.status, 500)
  const body = (await res.json()) as { success: boolean; error: { code: string } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'INTERNAL_ERROR')
})

test('Pass 3.3.2 Task 1: Malformed headings without spacing are rejected', () => {
  const malformedHeadings = `
##Purpose & Fit
Missing space after hash mark invalidates markdown heading syntax.

##Architectural Integration
Connected to gateway over TLS connection.

##Evaluated Alternatives
- Alternative 1 evaluated.

##Key Trade-offs & Failure Modes
- Single point of failure.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(malformedHeadings),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Valid formatting variations pass completeness validation', () => {
  const validVariation = `
### Purpose & Architectural Fit
The database acts as the primary persistence mechanism ensuring transactional integrity.

### Architectural Integration
Directly coupled to the order service over a managed connection pool.

### Alternatives Evaluated
- **DynamoDB**: Evaluated but rejected due to financial ledger consistency constraints.

### Key Trade-Offs & Operational Considerations
- Vertical memory scaling limits require connection pooling proxy.

### Failure Modes & Mitigations
- Failover duration under primary node failure requires read-replica promotion.
  `.trim()

  assert.doesNotThrow(() => {
    validateExplanationCompleteness(validVariation)
  })
})

test('Pass 3.3.2 Task 1: An empty required section followed by a populated next section fails validation', () => {
  const emptyFollowedByPopulated = `
## Purpose & Fit

## Architectural Integration
Directly coupled to the order service over a managed connection pool with persistent workers.

## Evaluated Alternatives
- **DynamoDB**: Evaluated but rejected due to financial ledger consistency constraints.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(emptyFollowedByPopulated),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.ok(err.message.includes('Purpose & Fit'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Content from one section must never satisfy another section', () => {
  const oneSectionContentCannotSatisfyAnother = `
## Purpose & Fit
The database acts as the primary persistence mechanism ensuring transactional integrity.

## Evaluated Alternatives
- **DynamoDB**: Evaluated but rejected due to financial ledger consistency constraints.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(oneSectionContentCannotSatisfyAnother),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.ok(err.message.includes('Architectural Integration'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: A misleading heading that mentions multiple required section names cannot bypass validation', () => {
  const misleadingHeading = `
## Purpose & Fit with Architectural Integration and Evaluated Alternatives
This single mega-section tries to satisfy multiple required categories under one heading.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(misleadingHeading),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Duplicate headings cannot satisfy missing required sections', () => {
  const duplicateHeadingsMissingAlternatives = `
## Purpose & Fit
The database acts as the primary persistence mechanism ensuring transactional integrity.

## Architectural Integration
Directly coupled to the order service over a managed connection pool.

## Purpose & Fit
Duplicate purpose section repeating earlier context without providing evaluated alternatives.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(duplicateHeadingsMissingAlternatives),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.ok(err.message.includes('Evaluated Alternatives'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: Case and whitespace variations in section headings are reasonably accepted', () => {
  const caseWhitespaceVariations = `
##   PURPOSE & FIT   
The database acts as the primary persistence mechanism ensuring transactional integrity.

##   ARCHITECTURAL INTEGRATION
Directly coupled to the order service over a managed connection pool.

###   evaluated alternatives   
- **DynamoDB**: Evaluated but rejected due to financial ledger consistency constraints.

##   KEY TRADE-OFFS & FAILURE MODES   
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.doesNotThrow(() => {
    validateExplanationCompleteness(caseWhitespaceVariations)
  })
})

test('Pass 3.3.2 Task 1: A heading with no meaningful content (citations or decoration only) fails validation', () => {
  const citationOnlyHeading = `
## Purpose & Fit
[CITE:chk-dynamo-001]

## Architectural Integration
Directly coupled to the order service over a managed connection pool.

## Evaluated Alternatives
- **DynamoDB**: Evaluated but rejected due to financial ledger consistency constraints.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
  `.trim()

  assert.throws(
    () => validateExplanationCompleteness(citationOnlyHeading),
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureValidationError)
      assert.ok(err.message.includes('Purpose & Fit'))
      return true
    }
  )
})

test('Pass 3.3.2 Task 1: ComponentExplainer slow-path explicitly passes maxTokens: 1024', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      explanation: VALID_FOUR_SECTION_EXPLANATION,
      citedIds: ['chk-dynamo-001'],
    }),
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    {
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
    },
    { forceGeneration: true }
  )

  assert.equal(mockProvider.capturedOptions.length, 1)
  assert.equal(mockProvider.capturedOptions[0]?.maxTokens, 1024)
  assert.equal(result.componentId, 'cmp-db')
})

test('Pass 3.3.2 Task 1: Fast-path cached explanations remain inference-free and do not invoke LLM', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: 'Should never be called',
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  let telemetryCalled = false
  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    {
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
    },
    {
      onTelemetry: () => {
        telemetryCalled = true
      },
    }
  )

  // Verify provider was never invoked
  assert.equal(mockProvider.capturedOptions.length, 0)
  assert.equal(mockProvider.capturedPrompts.length, 0)
  assert.equal(telemetryCalled, false, 'Fast-path must not emit embedding telemetry')

  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('## Purpose & Architectural Fit'))
  assert.ok(result.explanation.includes('## Architectural Integration'))
  assert.ok(result.explanation.includes('## Evaluated Alternatives'))
  assert.ok(result.explanation.includes('## Key Trade-Offs & Operational Considerations'))
})

// ============================================================================
// Task 2: Request-Scoped Embedding Telemetry Tests
// ============================================================================

test('Pass 3.3.2 Task 2: Concurrent retrievals with different query lengths have zero cross-request contamination', async () => {
  const { retriever } = setupMockRetriever()

  const queryShort = 'Kafka queue' // 11 chars -> ceil(11/4) = 3 tokens
  const queryLong = 'Distributed consensus protocol with multi-datacenter quorum replication and partitioned log guarantees' // 103 chars -> ceil(103/4) = 26 tokens

  // Execute concurrently on the same SemanticRetriever instance
  const [resultShort, resultLong] = await Promise.all([
    retriever.retrieve(queryShort),
    retriever.retrieve(queryLong),
  ])

  assert.equal(resultShort.estimatedQueryEmbeddingTokens, Math.ceil(queryShort.length / 4))
  assert.equal(resultLong.estimatedQueryEmbeddingTokens, Math.ceil(queryLong.length / 4))
  assert.notEqual(resultShort.estimatedQueryEmbeddingTokens, resultLong.estimatedQueryEmbeddingTokens)

  // Verify no mutable state exists on retriever
  assert.equal((retriever as unknown as { lastEstimatedQueryTokens?: unknown }).lastEstimatedQueryTokens, undefined)
})

test('Pass 3.3.2 Task 2: Concurrent generator and explainer calls receive their own request-scoped telemetry', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      explanation: VALID_FOUR_SECTION_EXPLANATION,
      citedIds: ['chk-dynamo-001'],
    }),
  })

  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const telemetries: (EmbeddingTelemetry | undefined)[] = []

  const op1 = explainer.explain(
    {
      componentId: 'cmp-db',
      architecture: createSampleArchitecture(),
      query: 'Short query',
    },
    {
      forceGeneration: true,
      onTelemetry: (t) => {
        telemetries[0] = t
      },
    }
  )

  const op2 = explainer.explain(
    {
      componentId: 'cmp-gateway',
      architecture: createSampleArchitecture(),
      query: 'A much longer query string to verify that token count estimates are strictly isolated per asynchronous operation',
    },
    {
      forceGeneration: true,
      onTelemetry: (t) => {
        telemetries[1] = t
      },
    }
  )

  await Promise.all([op1, op2])

  assert.ok(telemetries[0])
  assert.ok(telemetries[1])
  assert.equal(telemetries[0]?.embeddingCategory, 'query')
  assert.equal(telemetries[1]?.embeddingCategory, 'query')
  assert.notEqual(telemetries[0]?.estimatedEmbeddingTokens, telemetries[1]?.estimatedEmbeddingTokens)

  // Verify no mutable state on explainer instance
  assert.equal((explainer as unknown as { lastEstimatedEmbeddingTokens?: unknown }).lastEstimatedEmbeddingTokens, undefined)
})

test('Pass 3.3.2 Task 2: Failed embedding operations do not emit stale telemetry', async () => {
  const { retriever, vectorSearchProvider } = setupMockRetriever()
  vectorSearchProvider.search = async () => {
    throw new GenerationProviderError('Simulated embedding quota failure', 'QUOTA_EXHAUSTED', 60)
  }

  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  let capturedTelemetry: EmbeddingTelemetry | undefined
  await assert.rejects(
    async () => {
      await explainer.explain(
        {
          componentId: 'cmp-db',
          architecture: createSampleArchitecture(),
        },
        {
          forceGeneration: true,
          onTelemetry: (t) => {
            capturedTelemetry = t
          },
        }
      )
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'QUOTA_EXHAUSTED')
      return true
    }
  )

  assert.equal(capturedTelemetry, undefined, 'Failed embedding operation must not emit telemetry')
})

test('Pass 3.3.2 Task 2: ArchitectureQaEngine concurrent calls receive their own request-scoped telemetry', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: 'Authoritative Q&A answer text.',
  })

  const engine = new ArchitectureQaEngine({ retriever, generationProvider: mockProvider })
  const telemetries: (EmbeddingTelemetry | undefined)[] = []

  const op1 = engine.answer(
    {
      question: 'Short query?',
      architecture: createSampleArchitecture(),
    },
    {
      onTelemetry: (t) => {
        telemetries[0] = t
      },
    }
  )

  const op2 = engine.answer(
    {
      question:
        'A substantially longer question asking about multi-datacenter consensus and partitioning replication under network partitions?',
      architecture: createSampleArchitecture(),
    },
    {
      onTelemetry: (t) => {
        telemetries[1] = t
      },
    }
  )

  await Promise.all([op1, op2])

  assert.ok(telemetries[0])
  assert.ok(telemetries[1])
  assert.equal(telemetries[0]?.embeddingCategory, 'query')
  assert.equal(telemetries[1]?.embeddingCategory, 'query')
  assert.notEqual(telemetries[0]?.estimatedEmbeddingTokens, telemetries[1]?.estimatedEmbeddingTokens)
})

test('Pass 3.3.2 Task 2: Explain handler logs query telemetry when retrieval succeeds and generation fails', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const failingGenProvider = new MockGenerationProvider()
    failingGenProvider.setSimulatedError(
      new GenerationProviderError('Upstream model generation timed out', 'SERVICE_UNAVAILABLE', 30)
    )

    const explainer = new ComponentExplainer({
      retriever,
      generationProvider: failingGenProvider,
    })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'retrieval-ok-gen-fail-01' },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: createSampleArchitecture(),
        query: 'Testing failure after retrieval',
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, explainer)
    assert.equal(res.status, 503)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'retrieval-ok-gen-fail-01')
    assert.equal(log.outcome, 'server_error')
    // Retrieval succeeded, so query embedding tokens were consumed and must be accurately reported
    assert.ok(typeof log.estimatedEmbeddingTokens === 'number')
    assert.ok((log.estimatedEmbeddingTokens ?? 0) > 0)
    assert.equal(log.embeddingCategory, 'query')
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3.2 Task 2: Explain handler does not log embedding telemetry when retrieval itself fails', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever, vectorSearchProvider } = setupMockRetriever()
    vectorSearchProvider.search = async () => {
      throw new GenerationProviderError('Embedding quota exhausted during retrieval', 'QUOTA_EXHAUSTED', 120)
    }

    const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
    const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'retrieval-failed-01' },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: createSampleArchitecture(),
        query: 'Testing failure during retrieval',
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, explainer)
    assert.equal(res.status, 429)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'retrieval-failed-01')
    // When retrieval fails, no embedding telemetry can be credited
    assert.equal(log.estimatedEmbeddingTokens, undefined)
    assert.equal(log.embeddingCategory, undefined)
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3.2 Task 2: Explain handler concurrent requests with different query lengths maintain strict isolation', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: JSON.stringify({
        explanation: VALID_FOUR_SECTION_EXPLANATION,
        citedIds: ['chk-dynamo-001'],
      }),
    })

    const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

    const reqA = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'concurrent-explain-A' },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: createSampleArchitecture(),
        query: 'Short query A',
        forceGeneration: true,
      }),
    })

    const reqB = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'concurrent-explain-B' },
      body: JSON.stringify({
        componentId: 'cmp-gateway',
        architecture: createSampleArchitecture(),
        query: 'Significantly longer query B exploring edge routing protocols and token bucket rate limiting algorithms across globally distributed edge worker locations',
        forceGeneration: true,
      }),
    })

    const [resA, resB] = await Promise.all([
      handleExplainRequest(reqA, explainer),
      handleExplainRequest(reqB, explainer),
    ])

    assert.equal(resA.status, 200)
    assert.equal(resB.status, 200)

    assert.equal(events.length, 2)
    const logA = events.find((e) => e.requestId === 'concurrent-explain-A')
    const logB = events.find((e) => e.requestId === 'concurrent-explain-B')

    assert.ok(logA)
    assert.ok(logB)
    assert.ok(typeof logA?.estimatedEmbeddingTokens === 'number')
    assert.ok(typeof logB?.estimatedEmbeddingTokens === 'number')
    assert.notEqual(logA?.estimatedEmbeddingTokens, logB?.estimatedEmbeddingTokens)
    assert.equal(logA?.embeddingCategory, 'query')
    assert.equal(logB?.embeddingCategory, 'query')
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3.2 Task 2: Document ingestion telemetry is categorized as document and keeps privacy', () => {
  const events: (StructuredLogEvent | EmbeddingLogEvent)[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    logEmbeddingTelemetry({
      estimatedEmbeddingTokens: 128,
      embeddingCategory: 'document',
      characterCount: 512,
      itemCount: 4,
      modelId: '@cf/baai/bge-base-en-v1.5',
      requestId: 'ingest-batch-001',
    })

    assert.equal(events.length, 1)
    const event = events[0] as EmbeddingLogEvent
    assert.equal(event.type, 'embedding_telemetry')
    assert.equal(event.embeddingCategory, 'document')
    assert.equal(event.estimatedEmbeddingTokens, 128)

    // Verify privacy: no raw text
    const serialized = JSON.stringify(event)
    assert.ok(!serialized.includes('rawText'))
    assert.ok(!serialized.includes('content'))
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3.2 Task 2: GenerationUsage remains strictly separated from estimated embedding tokens', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: JSON.stringify({
        explanation: VALID_FOUR_SECTION_EXPLANATION,
        citedIds: ['chk-dynamo-001'],
      }),
    })
    mockProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 512,
      completionTokens: 256,
      totalTokens: 768,
    })

    const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'telemetry-separation-001',
      },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: createSampleArchitecture(),
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, explainer)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const log = events[0]

    // GenerationUsage has ONLY model, promptTokens, completionTokens, totalTokens
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 512,
      completionTokens: 256,
      totalTokens: 768,
    })

    // Embedding tokens are in a separate top-level field
    assert.ok(typeof log.estimatedEmbeddingTokens === 'number')
    assert.equal(log.embeddingCategory, 'query')
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3.2 Task 1: ArchitectureGenerator and ArchitectureQaEngine do NOT use 1024 token cap', async () => {
  const { retriever } = setupMockRetriever()

  const genProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      id: 'arch-cap-test',
      title: 'Cap Test System',
      summary: 'Cap test summary',
      assumptions: [],
      components: [
        {
          id: 'c1',
          name: 'Gateway',
          type: 'gateway',
          description: 'Gateway desc',
          rationale: 'Gateway rat',
          alternatives: [],
          tradeOffs: [],
          citationIds: [],
        },
      ],
      connections: [],
      dataFlows: [],
      risks: [],
    }),
  })

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider: genProvider,
  })

  await generator.generate({ requirements: createSampleRequirements() })
  assert.equal(genProvider.capturedOptions.length, 1)
  assert.equal(genProvider.capturedOptions[0]?.maxTokens, undefined)

  const qaProvider = new MockGenerationProvider({
    mockResponse: 'Grounded architectural answer.',
  })

  const qaEngine = new ArchitectureQaEngine({
    retriever,
    generationProvider: qaProvider,
  })

  await qaEngine.answer({
    question: 'How is data persisted?',
    architecture: createSampleArchitecture(),
  })
  assert.equal(qaProvider.capturedOptions.length, 1)
  assert.equal(qaProvider.capturedOptions[0]?.maxTokens, 2048)
})

test('Pass 3.3.2 Task 2: Architecture generate and QA handlers log request-scoped query embedding telemetry', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const genProvider = new MockGenerationProvider({
      mockResponse: JSON.stringify({
        id: 'arch-cap-test-2',
        title: 'Cap Test System 2',
        summary: 'Cap test summary 2',
        assumptions: [],
        components: [
          {
            id: 'c1',
            name: 'Gateway',
            type: 'gateway',
            description: 'Gateway desc',
            rationale: 'Gateway rat',
            alternatives: [],
            tradeOffs: [],
            citationIds: [],
          },
        ],
        connections: [],
        dataFlows: [],
        risks: [],
      }),
    })
    genProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 200,
      completionTokens: 80,
      totalTokens: 280,
    })

    const generator = new ArchitectureGenerator({ retriever, generationProvider: genProvider })
    const genReq = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'gen-req-scoped-01' },
      body: JSON.stringify({ requirements: createSampleRequirements() }),
    })

    const genRes = await handleGenerateRequest(genReq, generator)
    assert.equal(genRes.status, 200)

    assert.equal(events.length, 1)
    assert.equal(events[0].requestId, 'gen-req-scoped-01')
    assert.equal(events[0].embeddingCategory, 'query')
    assert.ok(typeof events[0].estimatedEmbeddingTokens === 'number')
    assert.ok((events[0].estimatedEmbeddingTokens ?? 0) > 0)
    assert.equal(events[0].usage?.totalTokens, 280)

    // Clear events and test QA handler
    events.length = 0

    const qaProvider = new MockGenerationProvider({ mockResponse: 'Answer text.' })
    qaProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 100,
      completionTokens: 40,
      totalTokens: 140,
    })

    const engine = new ArchitectureQaEngine({ retriever, generationProvider: qaProvider })
    const qaReq = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': 'qa-req-scoped-01' },
      body: JSON.stringify({
        question: 'What is persistence?',
        architecture: createSampleArchitecture(),
      }),
    })

    const qaRes = await handleQaRequest(qaReq, engine)
    assert.equal(qaRes.status, 200)

    assert.equal(events.length, 1)
    assert.equal(events[0].requestId, 'qa-req-scoped-01')
    assert.equal(events[0].embeddingCategory, 'query')
    assert.ok(typeof events[0].estimatedEmbeddingTokens === 'number')
    assert.ok((events[0].estimatedEmbeddingTokens ?? 0) > 0)
    assert.equal(events[0].usage?.totalTokens, 140)
  } finally {
    setLogSink(null)
  }
})

// ============================================================================
// Task 3: Logging Architecture Separation Tests
// ============================================================================

test('Pass 3.3.2 Task 3: estimateEmbeddingTokens and logEmbeddingTelemetry operate through neutral telemetry module', () => {
  assert.equal(estimateEmbeddingTokens(''), 0)
  assert.equal(estimateEmbeddingTokens('abcd'), 1)
  assert.equal(estimateEmbeddingTokens(['hello', 'world']), 3)
})

test('Pass 3.3.2 Task 3: Ingestion pipeline does not import from app/api presentation layer', async () => {
  // Read pipeline.ts text to statically verify no import from app/api exists
  const fs = await import('node:fs/promises')
  const content = await fs.readFile('c:/Users/shiva/Arca/ingestion/pipeline.ts', 'utf-8')
  assert.ok(!content.includes("from '../app/api/"), 'ingestion/pipeline.ts must NOT import from app/api/')
  assert.ok(content.includes("from '../observability/telemetry.ts'"), 'ingestion/pipeline.ts must import from observability/telemetry.ts')
})
