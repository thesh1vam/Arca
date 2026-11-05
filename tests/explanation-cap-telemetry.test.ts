/**
 * Arca Phase 11.5 Pass 3.3 Regression Tests:
 * Component Explanation Token Cap & Embedding Observability
 *
 * Validates:
 * 1. Explicit maxTokens: 1024 on every slow-path component explanation generation call.
 * 2. Unaltered provider limits on architecture generation (4096) and Q&A (2048).
 * 3. Completeness of all four required Markdown sections in component explanations.
 * 4. Parseability of complex component explanations with multiple dependencies and alternatives.
 * 5. Fast paths remain inference-free (no LLM generation, no query embedding).
 * 6. Truncated or malformed LLM output is handled via standard error paths.
 * 7. Estimated embedding tokens calculated using Math.ceil(characterCount / 4).
 * 8. Category distinction: 'query' vs 'document'.
 * 9. Absolute privacy: no raw query, prompt, document, or chunk text in logs.
 * 10. Strict separation: estimated embedding tokens never modify or aggregate into GenerationUsage.
 * 11. No duplicate telemetry events emitted.
 * 12. Preserved error propagation, quota fast-fail, and abort cancellation.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  ArchitectureGenerator,
  ArchitectureQaEngine,
  ComponentExplainer,
  GenerationProviderError,
  MockGenerationProvider,
} from '../generation/index.ts'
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

function createSampleRequirements(): Requirements {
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
// Task 1: Component Explanation Token Cap Tests
// ============================================================================

test('Pass 3.3 Task 1: ComponentExplainer slow-path explicitly passes maxTokens: 1024', async () => {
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

  // Verify generation call was made
  assert.equal(mockProvider.capturedOptions.length, 1)
  const options = mockProvider.capturedOptions[0]
  assert.ok(options, 'GenerationProviderOptions must be defined')
  assert.equal(
    options.maxTokens,
    1024,
    'ComponentExplainer slow-path MUST explicitly pass maxTokens: 1024'
  )

  // Result verification
  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('## Purpose & Fit'))
  assert.ok(result.explanation.includes('## Architectural Integration'))
  assert.ok(result.explanation.includes('## Evaluated Alternatives'))
  assert.ok(result.explanation.includes('## Key Trade-offs & Failure Modes'))
})

test('Pass 3.3 Task 1: ArchitectureGenerator and ArchitectureQaEngine do NOT use 1024 token limit', async () => {
  const { retriever } = setupMockRetriever()

  // 1. ArchitectureGenerator leaves maxTokens undefined to preserve provider defaults (e.g. 4096 in CloudflareWorkersAIGenerationProvider)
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
  assert.notEqual(
    genProvider.capturedOptions[0]?.maxTokens,
    1024,
    'ArchitectureGenerator must NOT use 1024 token cap'
  )
  assert.equal(
    genProvider.capturedOptions[0]?.maxTokens,
    undefined,
    'ArchitectureGenerator must preserve provider defaults (undefined options.maxTokens)'
  )

  // 2. ArchitectureQaEngine explicitly passes maxTokens: 2048 (its designated limit)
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
  assert.notEqual(
    qaProvider.capturedOptions[0]?.maxTokens,
    1024,
    'ArchitectureQaEngine must NOT use 1024 token cap'
  )
  assert.equal(
    qaProvider.capturedOptions[0]?.maxTokens,
    2048,
    'ArchitectureQaEngine must maintain its 2048 maxTokens limit'
  )
})

test('Pass 3.3 Task 1: Component explanation retains all four required sections on complex fixtures', async () => {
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
      focus: 'trade-offs',
    },
    { forceGeneration: true }
  )

  const text = result.explanation
  assert.ok(text.includes('## Purpose & Fit'), 'Missing Purpose & Fit section')
  assert.ok(text.includes('## Architectural Integration'), 'Missing Architectural Integration section')
  assert.ok(text.includes('## Evaluated Alternatives'), 'Missing Evaluated Alternatives section')
  assert.ok(text.includes('## Key Trade-offs & Failure Modes'), 'Missing Key Trade-offs & Failure Modes section')

  // Validate that each section contains substantive content (non-empty)
  const sections = text.split(/##\s+/)
  for (const section of sections) {
    if (!section.trim()) continue
    const lines = section.trim().split('\n')
    const header = lines[0]
    const content = lines.slice(1).join('\n').trim()
    assert.ok(
      content.length > 20,
      `Section "${header}" must contain meaningful substantive content, found length ${content.length}`
    )
  }
})

test('Pass 3.3 Task 1: Truncated or malformed LLM JSON follows existing fallback behavior', async () => {
  const { retriever } = setupMockRetriever()

  // Malformed / truncated JSON where output was cut off mid-stream
  const truncatedProvider = new MockGenerationProvider({
    mockResponse: '{"explanation": "## Purpose & Fit\\nIncomplete thought that got cut off mid-sentence',
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: truncatedProvider,
  })

  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: arch },
    { forceGeneration: true }
  )

  // Verify that the existing fallback mechanism cleanly extracts the markdown without throwing an unhandled exception
  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('Incomplete thought that got cut off'))
})

test('Pass 3.3 Task 1: Fast-path cached explanations remain inference-free and do not invoke LLM', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: 'Should never be called',
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()

  // Normal call without forceGeneration: can reuse architecture context
  const result = await explainer.explain({
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
  })

  // Verify provider was never invoked
  assert.equal(mockProvider.capturedOptions.length, 0, 'Fast-path must not invoke generation provider')
  assert.equal(mockProvider.capturedPrompts.length, 0, 'Fast-path must not build generation prompt')
  assert.equal(explainer.lastEstimatedEmbeddingTokens, undefined, 'Fast-path must not run query embedding')

  // Result remains fully valid with architecture context sections
  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('## Purpose & Architectural Fit'))
  assert.ok(result.explanation.includes('## Architectural Integration'))
  assert.ok(result.explanation.includes('## Evaluated Alternatives'))
  assert.ok(result.explanation.includes('## Key Trade-Offs & Operational Considerations'))
})

// ============================================================================
// Task 2: Estimated Embedding Token Telemetry Tests
// ============================================================================

test('Pass 3.3 Task 2: estimateEmbeddingTokens calculates Math.ceil(characterCount / 4) accurately', () => {
  // Single string tests
  assert.equal(estimateEmbeddingTokens(''), 0)
  assert.equal(estimateEmbeddingTokens('a'), 1)
  assert.equal(estimateEmbeddingTokens('abcd'), 1)
  assert.equal(estimateEmbeddingTokens('abcde'), 2)
  assert.equal(estimateEmbeddingTokens('12345678'), 2)
  assert.equal(estimateEmbeddingTokens('123456789'), 3)

  // Array of strings (sum of lengths)
  assert.equal(estimateEmbeddingTokens([]), 0)
  assert.equal(estimateEmbeddingTokens(['hello', 'world']), 3) // 5 + 5 = 10 chars -> ceil(10/4) = 3
  assert.equal(estimateEmbeddingTokens(['a', 'b', 'c', 'd']), 1) // 4 chars -> 1 token
  assert.equal(estimateEmbeddingTokens(['a'.repeat(100), 'b'.repeat(250), 'c'.repeat(45)]), 99) // 395 chars -> 99 tokens
})

test('Pass 3.3 Task 2: SemanticRetriever tracks query embedding telemetry', async () => {
  const { retriever } = setupMockRetriever()
  const query = 'Consistent hashing ring partition'
  const expectedTokens = Math.ceil(query.length / 4) // 34 chars -> 9 tokens

  const result = await retriever.retrieve(query)
  assert.equal(result.estimatedQueryEmbeddingTokens, expectedTokens)
  assert.equal(retriever.lastEstimatedQueryTokens, expectedTokens)
})

test('Pass 3.3 Task 2: MockEmbeddingProvider records lastEstimatedTokens', async () => {
  const mockProvider = new MockEmbeddingProvider()
  const chunks = ['First document chunk content', 'Second chunk with more architecture details']
  const totalLength = chunks[0].length + chunks[1].length
  const expected = Math.ceil(totalLength / 4)

  await mockProvider.generateEmbeddings(chunks)
  assert.equal(mockProvider.lastEstimatedTokens, expected)

  // Empty batch check
  await mockProvider.generateEmbeddings([])
  assert.equal(mockProvider.lastEstimatedTokens, 0)
})

test('Pass 3.3 Task 2: logEmbeddingTelemetry emits dedicated document event without leaking raw text', () => {
  const events: (StructuredLogEvent | EmbeddingLogEvent)[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    logEmbeddingTelemetry({
      estimatedEmbeddingTokens: 42,
      embeddingCategory: 'document',
      characterCount: 168,
      itemCount: 4,
      modelId: '@cf/baai/bge-base-en-v1.5',
      requestId: 'doc-batch-001',
    })

    assert.equal(events.length, 1)
    const event = events[0] as EmbeddingLogEvent
    assert.equal(event.type, 'embedding_telemetry')
    assert.equal(event.estimatedEmbeddingTokens, 42)
    assert.equal(event.embeddingCategory, 'document')
    assert.equal(event.characterCount, 168)
    assert.equal(event.itemCount, 4)
    assert.equal(event.modelId, '@cf/baai/bge-base-en-v1.5')
    assert.equal(event.requestId, 'doc-batch-001')

    // Confirm no raw text fields exist
    const serialized = JSON.stringify(event)
    assert.ok(!serialized.includes('rawText'))
    assert.ok(!serialized.includes('chunks'))
    assert.ok(!serialized.includes('content'))
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3 Task 2: Handlers attach query embedding telemetry to request completion log without modifying GenerationUsage', async () => {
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

    const explainer = new ComponentExplainer({
      retriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'telemetry-explain-001',
      },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: createSampleArchitecture(),
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, explainer)
    assert.equal(res.status, 200)

    // Exactly one structured completion log emitted
    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'telemetry-explain-001')
    assert.equal(log.outcome, 'success')

    // 1. Verified generation usage remains untouched
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 512,
      completionTokens: 256,
      totalTokens: 768,
    })

    // 2. Estimated embedding tokens are separate top-level fields
    assert.ok(typeof log.estimatedEmbeddingTokens === 'number')
    assert.ok(log.estimatedEmbeddingTokens > 0)
    assert.equal(log.embeddingCategory, 'query')

    // 3. Absolute privacy: log does not contain query text or prompt
    const serialized = JSON.stringify(log)
    assert.ok(!serialized.includes('Order Processing System'))
    assert.ok(!serialized.includes('PostgreSQL Relational DB'))
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3 Task 2: Architecture generate handler includes query embedding telemetry and exactly one log event', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: JSON.stringify({
        id: 'arch-gen-telemetry-test',
        title: 'Generated Telemetry Arch',
        summary: 'Arch summary',
        assumptions: [],
        components: [
          {
            id: 'c1',
            name: 'API Gateway',
            type: 'gateway',
            description: 'Edge gateway',
            rationale: 'Edge routing',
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
    mockProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 300,
      completionTokens: 100,
      totalTokens: 400,
    })

    const generator = new ArchitectureGenerator({
      retriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'telemetry-generate-001',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)

    // Verify exactly one log event
    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'telemetry-generate-001')
    assert.equal(log.outcome, 'success')

    // Strict usage separation
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 300,
      completionTokens: 100,
      totalTokens: 400,
    })

    // Estimated embedding tokens present and categorized as 'query'
    assert.ok(typeof log.estimatedEmbeddingTokens === 'number')
    assert.ok(log.estimatedEmbeddingTokens > 0)
    assert.equal(log.embeddingCategory, 'query')
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3 Task 2: Architecture QA handler includes query embedding telemetry and exactly one log event', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const { retriever } = setupMockRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: 'The architecture uses PostgreSQL for transactional persistence.',
    })
    mockProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 200,
      completionTokens: 50,
      totalTokens: 250,
    })

    const engine = new ArchitectureQaEngine({
      retriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'telemetry-qa-001',
      },
      body: JSON.stringify({
        question: 'What is the persistence mechanism?',
        architecture: createSampleArchitecture(),
      }),
    })

    const res = await handleQaRequest(req, engine)
    assert.equal(res.status, 200)

    // Exactly one log event
    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'telemetry-qa-001')
    assert.equal(log.outcome, 'success')

    // Strict usage separation
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 200,
      completionTokens: 50,
      totalTokens: 250,
    })

    assert.ok(typeof log.estimatedEmbeddingTokens === 'number')
    assert.ok(log.estimatedEmbeddingTokens > 0)
    assert.equal(log.embeddingCategory, 'query')
  } finally {
    setLogSink(null)
  }
})

test('Pass 3.3 Regression: Explainer preserves QUOTA_EXHAUSTED with HTTP 429 and Retry-After', async () => {
  const { retriever } = setupMockRetriever()
  const quotaErr = new GenerationProviderError(
    'Workers AI daily neuron quota exceeded',
    'QUOTA_EXHAUSTED',
    1800,
    Math.floor(Date.now() / 1000) + 1800
  )

  const failingProvider = new MockGenerationProvider()
  failingProvider.setSimulatedError(quotaErr)

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: failingProvider,
  })

  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'explain-quota-test-33',
    },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: createSampleArchitecture(),
      forceGeneration: true,
    }),
  })

  const res = await handleExplainRequest(req, explainer)
  assert.equal(res.status, 429)
  assert.equal(res.headers.get('retry-after'), '1800')

  const body = (await res.json()) as { success: boolean; error: { code: string; retryAfterSeconds?: number } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'QUOTA_EXHAUSTED')
  assert.equal(body.error.retryAfterSeconds, 1800)
})

test('Pass 3.3 Regression: Explainer handles client abort with HTTP 499', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({ explanation: VALID_FOUR_SECTION_EXPLANATION }),
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const abortController = new AbortController()
  abortController.abort()

  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'explain-abort-test-33',
    },
    signal: abortController.signal,
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: createSampleArchitecture(),
      forceGeneration: true,
    }),
  })

  const res = await handleExplainRequest(req, explainer)
  assert.equal(res.status, 499)
  const body = (await res.json()) as { success: boolean; error: { code: string } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'REQUEST_ABORTED')
})

