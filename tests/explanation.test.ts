/**
 * Arca Component Explanation & Citation Grounding Tests (Phase 8)
 *
 * Validates the complete component explanation pipeline:
 * - Reusing architecture context without unnecessary LLM generation calls
 * - Retrieval-backed deep explanations with focused literature queries
 * - Insufficient evidence handling and boundary disclosures
 * - Missing component IDs and stale selection detection
 * - Model parsing fallbacks and error handling
 * - Authentic D1-backed citation resolution and rejection of fabricated citations
 * - Objective trade-off and alternative communication
 * - POST /api/component/explain HTTP route contract compliance
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import type { ComponentExplanationFocus } from '../contracts/explain.ts'
import {
  ArchitectureValidationError,
  buildRetrievalQueryForComponent,
  ComponentExplainer,
  ComponentNotFoundError,
  GenerationParsingError,
  GenerationProviderError,
  MockGenerationProvider,
} from '../generation/index.ts'
import type { GenerationPrompt } from '../generation/index.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
  VectorSearchError,
} from '../retrieval/index.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'
import { POST } from '../app/api/component/explain/route.ts'

function createSampleRequirements(): Requirements {
  return {
    id: 'req-sample',
    systemName: 'High-Throughput Order Platform',
    description: 'Processes financial orders with low latency and strong consistency.',
    functionalRequirements: [
      { id: 'fn-1', description: 'Accept order checkout payloads', priority: 'must-have' },
    ],
    nonFunctionalRequirements: [
      { id: 'nfn-1', category: 'latency', description: 'P99 latency < 100ms' },
    ],
    constraints: [],
    assumptions: [],
  }
}

function createSampleArchitecture(overrides?: Partial<Architecture>): Architecture {
  return {
    id: 'arch-sample-1',
    title: 'Order Processing System',
    summary: 'Distributed microservices architecture with Kafka, Redis, and PostgreSQL.',
    assumptions: ['High read/write workload'],
    requirements: createSampleRequirements(),
    components: [
      {
        id: 'cmp-gateway',
        name: 'API Gateway',
        type: 'gateway',
        description: 'Ingress routing and rate limiting.',
        rationale: 'Terminates TLS and enforces token bucket rate limiting.',
        alternatives: [{ name: 'Direct client access', rationale: 'Exposes microservices network' }],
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
          { name: 'MongoDB', rationale: 'Tunable consistency adds operational risk for financial ledgers' },
        ],
        tradeOffs: [
          'Vertical write scaling ceiling',
          'Connection pool saturation under burst traffic',
        ],
        citationIds: ['cite-ddia-01'],
      },
      {
        id: 'cmp-queue',
        name: 'Kafka Message Bus',
        type: 'event-stream',
        description: 'Partitioned write log for order events.',
        rationale: 'Decouples order submission from asynchronous downstream fulfillment.',
        alternatives: [{ name: 'RabbitMQ', rationale: 'Lacks persistent replay log' }],
        tradeOffs: ['Eventual consistency lag'],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'Executes transactional order writes',
        isBidirectional: true,
        isAsync: false,
      },
      {
        id: 'conn-2',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-queue',
        protocol: 'kafka',
        description: 'Publishes OrderCreated events',
        isBidirectional: false,
        isAsync: true,
      },
    ],
    dataFlows: [
      {
        id: 'flow-1',
        name: 'Order Submission Flow',
        description: 'Ingress order routed to database and message bus.',
        type: 'write',
        componentIds: ['cmp-gateway', 'cmp-db', 'cmp-queue'],
        steps: [
          {
            stepNumber: 1,
            componentId: 'cmp-gateway',
            targetComponentId: 'cmp-db',
            action: 'Commit order balance',
          },
        ],
      },
    ],
    risks: [
      {
        id: 'risk-1',
        title: 'Connection Exhaustion',
        category: 'bottleneck',
        severity: 'high',
        description: 'Postgres connection limit reached during peak checkouts.',
        mitigation: 'Deploy PgBouncer connection pooler.',
        affectedComponentIds: ['cmp-db'],
      },
    ],
    citations: [
      {
        id: 'cite-ddia-01',
        documentId: 'doc-ddia',
        sourceTitle: 'Designing Data-Intensive Applications (2017)',
        author: "O'Reilly Media",
        snippet: 'Transactions provide ACID guarantees to simplify application concurrency.',
        metadata: {
          canonicalUrl: 'https://dataintensive.net',
          sourceId: 'src-ddia-kleppmann',
          licensingTier: 'academic-fair-use',
        },
      },
    ],
    ...overrides,
  }
}

function setupMockRetriever() {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // Register authentic knowledge chunk in mock D1 hydration
  hydrationProvider.registerChunk({
    chunkId: 'chk-dynamo-001',
    documentId: 'doc-amazon-dynamo',
    sourceId: 'src-amazon-dynamo-2007',
    sourceTitle: 'Amazon Dynamo: Highly Available Key-Value Store',
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    publisher: 'ACM SOSP',
    sectionTitle: 'System Architecture and Partitioning',
    sourceType: 'paper',
    content: 'Dynamo chooses eventual consistency over strict consistency to maximize write availability.',
    contentHash: 'hash-dynamo-001',
    tokenCount: 15,
  })

  // Register vector in mock Vectorize index
  vectorSearchProvider.registerRecord(
    'chk-dynamo-001',
    new Array(768).fill(0.1),
    { sourceId: 'src-amazon-dynamo-2007', documentId: 'doc-amazon-dynamo' }
  )

  // Configure search to return chk-dynamo-001 with high score
  vectorSearchProvider.search = async () => [
    {
      id: 'chk-dynamo-001',
      score: 0.92,
      metadata: { sourceId: 'src-amazon-dynamo-2007', documentId: 'doc-amazon-dynamo' },
    },
  ]

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  return { retriever, vectorSearchProvider, hydrationProvider }
}

class CallbackGenerationProvider extends MockGenerationProvider {
  private readonly callback: (prompt: GenerationPrompt) => string

  constructor(callback: (prompt: GenerationPrompt) => string) {
    super()
    this.callback = callback
  }

  override async generate(prompt: GenerationPrompt): Promise<string> {
    this.capturedPrompts.push(prompt)
    return this.callback(prompt)
  }
}

test('reusing existing architecture explanation data without an unnecessary generation call', async () => {
  const { retriever } = setupMockRetriever()

  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({ explanation: 'Deep LLM response', citedIds: [] })
  )

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  // Verification 1: canReuseArchitectureContext returns true for complete component
  const canReuse = explainer.canReuseArchitectureContext(targetComp, {
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
  })
  assert.equal(canReuse, true)

  // Verification 2: Executing explain reuses context without invoking generation provider
  const result = await explainer.explain({
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
  })

  assert.equal(mockProvider.capturedPrompts.length, 0, 'Generation provider must NOT be invoked when context is reusable')
  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('PostgreSQL Relational DB'))
  assert.ok(result.explanation.includes('Selection Rationale'))
  assert.ok(result.explanation.includes('Cassandra NoSQL'))
  assert.ok(result.explanation.includes('Accepted Trade-offs') || result.explanation.includes('Key Trade-Offs'))
  // Citations preserved from architecture
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'cite-ddia-01')
  assert.equal(result.citations[0]?.sourceTitle, 'Designing Data-Intensive Applications (2017)')
})

test('valid component explanation generation with retrieval and literature citations', async () => {
  const { retriever } = setupMockRetriever()

  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL handles ACID transactions with strong consistency [CITE:chk-dynamo-001].

## Architectural Integration
Integrates directly downstream from the API Gateway and routes requests to persistent disks.

## Evaluated Alternatives
- **DynamoDB**: Evaluated and compared against Dynamo-style eventual consistency.

## Key Trade-Offs & Failure Modes
- Sacrifices write availability for consistency under network partitions.
      `.trim(),
      citedIds: ['chk-dynamo-001'],
      relatedComponentIds: ['cmp-gateway'],
    })
  )

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    {
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'all', // Focus 'all' triggers deep retrieval-backed explanation
    },
    { forceGeneration: true }
  )

  assert.equal(mockProvider.capturedPrompts.length, 1, 'Generation provider must be invoked for deep analysis')
  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('ACID transactions'))
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
  assert.equal(result.citations[0]?.author, 'ACM SOSP')
  assert.ok(result.relatedComponentIds?.includes('cmp-gateway'))
})

test('retrieval query construction with selected component and architecture context', () => {
  const arch = createSampleArchitecture()
  const comp = arch.components.find((c) => c.id === 'cmp-db')!

  const query = buildRetrievalQueryForComponent(comp, arch, 'trade-offs', 'How does it handle connection pool exhaustion?')

  assert.ok(query.includes('PostgreSQL Relational DB'))
  assert.ok(query.includes('database'))
  assert.ok(query.includes('Cassandra NoSQL vs MongoDB'))
  assert.ok(query.includes('How does it handle connection pool exhaustion?'))
  assert.ok(query.includes('Order Processing System'))
  assert.ok(query.length <= 2000, 'Query length must not exceed 2000 chars')
})

test('empty or insufficient retrieval evidence is disclosed transparently', async () => {
  const { retriever, vectorSearchProvider } = setupMockRetriever()
  // Mock empty search results
  vectorSearchProvider.search = async () => []

  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      explanation: `
## Purpose & Fit
Component operates as an ingress gateway.

## Architectural Integration
Ingress point for upstream clients routing to internal microservices.

## Evaluated Alternatives
- **Direct Access**: Rejected due to security and connection scaling risks.

## Key Trade-offs & Failure Modes
- Single point of failure if not deployed in multi-AZ redundancy.
      `.trim(),
      citedIds: [],
    }),
  })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    {
      componentId: 'cmp-gateway',
      architecture: arch,
      focus: 'all',
    },
    { forceGeneration: true }
  )

  assert.equal(result.componentId, 'cmp-gateway')
  // Verifies disclosure note is appended when evidence is insufficient
  assert.ok(
    result.explanation.includes('Evidence Note') ||
    result.explanation.includes('literature') ||
    result.explanation.includes('principles')
  )
  assert.equal(result.citations.length, 0, 'No citations fabricated when retrieval is empty')
})

test('invalid component IDs throw ComponentNotFoundError', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()

  await assert.rejects(
    async () => {
      await explainer.explain({
        componentId: 'cmp-non-existent',
        architecture: arch,
      })
    },
    (err: unknown) => {
      assert.ok(err instanceof ComponentNotFoundError)
      assert.equal(err.code, 'RESOURCE_NOT_FOUND')
      assert.ok(err.message.includes('cmp-non-existent'))
      return true
    }
  )
})

test('malformed model output gracefully falls back to text extraction', async () => {
  const { retriever } = setupMockRetriever()

  // Provider returns unformatted raw markdown instead of valid JSON
  const rawMarkdown = `
## Purpose & Fit
The PostgreSQL database serves as the transactional ledger.

## Architectural Integration
Direct downstream integration with application services over connection pool.

## Evaluated Alternatives
- **MongoDB**: Evaluated but rejected for lack of serializability.

## Key Trade-Offs & Failure Modes
High write workloads require sharding [CITE:chk-dynamo-001].
`
  const mockProvider = new MockGenerationProvider({ mockResponse: rawMarkdown })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const result = await explainer.explain(
    {
      componentId: 'cmp-db',
      architecture: arch,
      query: 'Explain ACID scaling',
    },
    { forceGeneration: true }
  )

  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('transactional ledger'))
  assert.ok(result.explanation.includes('Trade-Offs'))
  // Tag [CITE:chk-dynamo-001] was parsed from text and resolved against authentic pool
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
})

test('unsupported and fabricated citation IDs are filtered out', async () => {
  const { retriever } = setupMockRetriever()

  // Model hallucinates fake citation ID and URL
  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL serves as primary transactional store [CITE:cite-fabricated-999].

## Architectural Integration
Receives writes from order processing service over secure TLS.

## Evaluated Alternatives
- **MySQL**: Evaluated for simpler replication but PostgreSQL preferred.

## Key Trade-offs & Failure Modes
- Connection pooling exhaustion requires proxy layer.
      `.trim(),
      citedIds: ['chk-dynamo-001', 'cite-fabricated-999'],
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
      focus: 'all',
    },
    { forceGeneration: true }
  )

  // Only the authentic chk-dynamo-001 is included; cite-fabricated-999 was rejected
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
  assert.ok(!result.citations.some((c) => c.id === 'cite-fabricated-999'))
})

test('provider failures surface as SERVICE_UNAVAILABLE', async () => {
  const { retriever, vectorSearchProvider } = setupMockRetriever()
  vectorSearchProvider.search = async () => {
    throw new VectorSearchError('Vectorize connection timed out.')
  }

  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()

  await assert.rejects(
    async () => {
      await explainer.explain(
        {
          componentId: 'cmp-db',
          architecture: arch,
          query: 'Explain performance',
        },
        { forceGeneration: true }
      )
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      return true
    }
  )
})

test('trade-off communication and evaluated alternatives are preserved in explanations', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })

  const explainer = new ComponentExplainer({
    retriever,
    generationProvider: mockProvider,
  })

  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  const response = explainer.buildExplanationFromArchitectureContext(
    targetComp,
    arch,
    'trade-offs'
  )

  assert.equal(response.componentId, 'cmp-db')
  assert.ok(response.explanation.includes('Vertical write scaling ceiling'))
  assert.ok(response.explanation.includes('Connection pool saturation'))
})

test('POST /api/component/explain validates requests and returns canonical responses', async () => {
  const arch = createSampleArchitecture()

  // Case 1: Malformed JSON payload
  const malformedReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'invalid-json{{{',
  })
  const malformedRes = await POST(malformedReq)
  assert.equal(malformedRes.status, 400)
  const malformedBody = (await malformedRes.json()) as any
  assert.equal(malformedBody.success, false)
  assert.equal(malformedBody.error?.code, 'INVALID_INPUT')

  // Case 2: Missing component ID in architecture
  const missingCompReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-does-not-exist',
      architecture: arch,
      focus: 'overview',
    }),
  })
  const missingCompRes = await POST(missingCompReq)
  assert.equal(missingCompRes.status, 404)
  const missingCompBody = (await missingCompRes.json()) as any
  assert.equal(missingCompBody.success, false)
  assert.equal(missingCompBody.error?.code, 'RESOURCE_NOT_FOUND')

  // Case 3: Valid request using architecture context reuse
  const validReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
    }),
  })
  const validRes = await POST(validReq)
  assert.equal(validRes.status, 200)
  const validBody = (await validRes.json()) as any
  assert.equal(validBody.success, true)
  assert.equal(validBody.data?.componentId, 'cmp-db')
  assert.ok(validBody.data?.explanation.includes('PostgreSQL Relational DB'))
  assert.equal(validBody.data?.citations.length, 1)
})

test('POST /api/component/explain: schema-invalid JSON within size limit returns HTTP 400', async () => {
  const arch = createSampleArchitecture()
  const schemaInvalidReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      // componentId missing
      architecture: arch,
      focus: 'overview',
    }),
  })
  const schemaInvalidRes = await POST(schemaInvalidReq)
  assert.equal(schemaInvalidRes.status, 400)
  const schemaData = (await schemaInvalidRes.json()) as any
  assert.equal(schemaData.success, false)
  assert.equal(schemaData.error.code, 'INVALID_INPUT')
  assert.ok(Array.isArray(schemaData.error.details))
})

test('POST /api/component/explain: declared Content-Length above 100 KB returns HTTP 413', async () => {
  const arch = createSampleArchitecture()
  const oversizedHeaderReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '105000',
    },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
    }),
  })
  const oversizedHeaderRes = await POST(oversizedHeaderReq)
  assert.equal(oversizedHeaderRes.status, 413)
  assert.equal(oversizedHeaderRes.headers.get('cache-control'), 'no-store')
  const headerData = (await oversizedHeaderRes.json()) as any
  assert.equal(headerData.success, false)
  assert.equal(headerData.error.code, 'INVALID_INPUT')
  assert.equal(headerData.error.statusCode, 413)
  assert.ok(headerData.error.message.includes('100000 bytes'))
})

test('POST /api/component/explain: unmeasured streamed body crossing 100 KB cancels reader and returns HTTP 413', async () => {
  let cancelCalled = false
  let cancelReason: unknown = null
  const streamedOversized = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel(reason) {
      cancelCalled = true
      cancelReason = reason
    },
  })

  const streamedReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: streamedOversized,
    duplex: 'half',
  } as RequestInit)

  const streamedRes = await POST(streamedReq)
  assert.equal(streamedRes.status, 413)
  assert.equal(cancelCalled, true, 'Stream reader must be cancelled upon crossing byte limit')
  assert.ok(String(cancelReason).includes('maximum allowed size'))
  const streamData = (await streamedRes.json()) as any
  assert.equal(streamData.success, false)
  assert.equal(streamData.error.code, 'INVALID_INPUT')
  assert.equal(streamData.error.statusCode, 413)
})

test('POST /api/component/explain: multibyte UTF-8 input crossing byte limit returns HTTP 413', async () => {
  const arch = createSampleArchitecture()
  // 35,000 euro signs = 35,000 JS characters, but 105,000 UTF-8 bytes (> 100 KB)
  const multibyteReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: {
        ...arch,
        summary: '€'.repeat(35_000),
      },
      focus: 'overview',
    }),
  })
  const multibyteRes = await POST(multibyteReq)
  assert.equal(multibyteRes.status, 413)
  const multibyteData = (await multibyteRes.json()) as any
  assert.equal(multibyteData.success, false)
  assert.equal(multibyteData.error.code, 'INVALID_INPUT')
  assert.equal(multibyteData.error.statusCode, 413)
})

test('POST /api/component/explain: inaccurate Content-Length under limit with oversized stream returns HTTP 413', async () => {
  let inaccurateCancelCalled = false
  const inaccurateStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel() {
      inaccurateCancelCalled = true
    },
  })
  const inaccurateReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '5000',
    },
    body: inaccurateStream,
    duplex: 'half',
  } as RequestInit)
  const inaccurateRes = await POST(inaccurateReq)
  assert.equal(inaccurateRes.status, 413)
  assert.equal(inaccurateCancelCalled, true, 'Stream must be cancelled even when declared Content-Length was low')
  const inaccurateData = (await inaccurateRes.json()) as any
  assert.equal(inaccurateData.error.code, 'INVALID_INPUT')
  assert.equal(inaccurateData.error.statusCode, 413)
})

test('POST /api/component/explain: malformed, negative, or decimal Content-Length headers return HTTP 400', async () => {
  const arch = createSampleArchitecture()
  const malformedLengths = ['-10', 'bad-len', '33.3', '50MB']
  for (const badLength of malformedLengths) {
    const badLengthReq = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': badLength,
      },
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: arch,
        focus: 'overview',
      }),
    })
    const badLengthRes = await POST(badLengthReq)
    assert.equal(badLengthRes.status, 400, `Expected 400 for Content-Length "${badLength}"`)
    const badLengthData = (await badLengthRes.json()) as any
    assert.equal(badLengthData.error.code, 'INVALID_INPUT')
    assert.equal(badLengthData.error.statusCode, 400)
    assert.ok(badLengthData.error.message.includes('Malformed Content-Length'))
  }
})

test('POST /api/component/explain: stream failure before reaching size limit returns HTTP 400', async () => {
  const failingStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(100).fill(120))
      controller.error(new Error('Premature socket disconnect'))
    },
  })
  const streamErrorReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: failingStream,
    duplex: 'half',
  } as RequestInit)
  const streamErrorRes = await POST(streamErrorReq)
  assert.equal(streamErrorRes.status, 400)
  const streamErrorData = (await streamErrorRes.json()) as any
  assert.equal(streamErrorData.error.code, 'INVALID_INPUT')
  assert.equal(streamErrorData.error.statusCode, 400)
  assert.ok(streamErrorData.error.message.includes('Failed to read request body stream'))
})

test('POST /api/component/explain: stream cancellation failure does not mask HTTP 413 response', async () => {
  const streamWithThrowingCancel = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel() {
      throw new Error('Cancel failed unexpectedly in underlying runtime')
    },
  })
  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: streamWithThrowingCancel,
    duplex: 'half',
  } as RequestInit)
  const res = await POST(req)
  assert.equal(res.status, 413, 'Cancellation failure must NOT mask HTTP 413')
  const data = (await res.json()) as any
  assert.equal(data.error.code, 'INVALID_INPUT')
  assert.equal(data.error.statusCode, 413)
})

test('POST /api/component/explain: oversized request never invokes downstream explainer or retrieval', async () => {
  const arch = createSampleArchitecture()
  let explainerInvoked = false
  const explainerSpy = {
    async explain() {
      explainerInvoked = true
      throw new Error('Downstream explainer.explain must NOT be called on oversized requests')
    },
  } as unknown as ComponentExplainer

  const spyOversizedReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '150000',
    },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
    }),
  })
  const spyOversizedRes = await handleExplainRequest(spyOversizedReq, explainerSpy)
  assert.equal(spyOversizedRes.status, 413)
  assert.equal(explainerInvoked, false, 'Downstream explainer.explain was invoked despite payload being oversized')
})

test('POST /api/component/explain maps server-side model output errors to HTTP 500 INTERNAL_ERROR (NOT 400)', async () => {
  const arch = createSampleArchitecture()

  // 1. GenerationParsingError (model emits malformed JSON during deep explanation)
  const parsingFailingExplainer = {
    async explain() {
      throw new GenerationParsingError('Unexpected token in JSON at position 10', '{"bad')
    },
  } as unknown as ComponentExplainer

  const req1 = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
      forceGeneration: true,
    }),
  })
  const res1 = await handleExplainRequest(req1, parsingFailingExplainer)
  assert.equal(res1.status, 500)
  const data1 = (await res1.json()) as any
  assert.equal(data1.success, false)
  assert.equal(data1.error.code, 'INTERNAL_ERROR')
  assert.equal(data1.error.statusCode, 500)
  assert.ok(data1.error.message.includes('Generation model output error'))

  // 2. ArchitectureValidationError on model output (stage === 'output')
  const schemaFailingExplainer = {
    async explain() {
      throw new ArchitectureValidationError('Model produced malformed explanation output', undefined, 'output')
    },
  } as unknown as ComponentExplainer

  const req2 = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
      forceGeneration: true,
    }),
  })
  const res2 = await handleExplainRequest(req2, schemaFailingExplainer)
  assert.equal(res2.status, 500)
  const data2 = (await res2.json()) as any
  assert.equal(data2.success, false)
  assert.equal(data2.error.code, 'INTERNAL_ERROR')
  assert.equal(data2.error.statusCode, 500)
  assert.ok(data2.error.message.includes('Generation model output error'))
})

test('POST /api/component/explain maps RATE_LIMITED to HTTP 429 and SERVICE_UNAVAILABLE to HTTP 503', async () => {
  const arch = createSampleArchitecture()

  // 1. RATE_LIMITED -> 429
  const rateLimitedExplainer = {
    async explain() {
      throw new GenerationProviderError('Rate limit exceeded: 429', 'RATE_LIMITED')
    },
  } as unknown as ComponentExplainer

  const req1 = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
      forceGeneration: true,
    }),
  })
  const res1 = await handleExplainRequest(req1, rateLimitedExplainer)
  assert.equal(res1.status, 429)
  const data1 = (await res1.json()) as any
  assert.equal(data1.success, false)
  assert.equal(data1.error.code, 'RATE_LIMITED')
  assert.equal(data1.error.statusCode, 429)

  // 2. SERVICE_UNAVAILABLE -> 503
  const unavailableExplainer = {
    async explain() {
      throw new GenerationProviderError('Service temporarily unavailable: 503', 'SERVICE_UNAVAILABLE')
    },
  } as unknown as ComponentExplainer

  const req2 = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      focus: 'overview',
      forceGeneration: true,
    }),
  })
  const res2 = await handleExplainRequest(req2, unavailableExplainer)
  assert.equal(res2.status, 503)
  const data2 = (await res2.json()) as any
  assert.equal(data2.success, false)
  assert.equal(data2.error.code, 'SERVICE_UNAVAILABLE')
  assert.equal(data2.error.statusCode, 503)
})

test('fast-path decision matrix: complete context reuses architecture data across all supported focuses', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(() => {
    throw new Error('GenerationProvider must not be called on complete context fast-path')
  })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  const focuses: Array<ComponentExplanationFocus | undefined> = [
    undefined,
    'overview',
    'rationale',
    'trade-offs',
    'alternatives',
    'failure-modes',
    'all',
  ]

  for (const focus of focuses) {
    const canReuse = explainer.canReuseArchitectureContext(targetComp, {
      componentId: 'cmp-db',
      architecture: arch,
      focus,
    })
    assert.equal(canReuse, true, `Focus ${focus ?? 'default'} should be eligible for fast path`)

    const result = await explainer.explain({
      componentId: 'cmp-db',
      architecture: arch,
      focus,
    })
    assert.equal(result.componentId, 'cmp-db')
    assert.ok(result.explanation.length > 0)
    assert.equal(mockProvider.capturedPrompts.length, 0)
  }
})

test('fast-path decision matrix: explicit forceGeneration or custom query always bypasses fast path', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
Deep literature insight into PostgreSQL persistence mechanisms.

## Architectural Integration
Directly coupled to upstream transaction managers and downstream storage.

## Evaluated Alternatives
- **Cassandra**: Evaluated for distributed write throughput.

## Key Trade-offs & Failure Modes
- Single writer bottleneck limits vertical write scaling.
      `.trim(),
      citedIds: ['chk-dynamo-001'],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  // 1. forceGeneration: true
  const canReuseForce = explainer.canReuseArchitectureContext(targetComp, {
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
    forceGeneration: true,
  })
  assert.equal(canReuseForce, false, 'forceGeneration must bypass fast path')

  await explainer.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )
  assert.equal(mockProvider.capturedPrompts.length, 1)

  // 2. Custom query present
  mockProvider.capturedPrompts.length = 0
  const canReuseQuery = explainer.canReuseArchitectureContext(targetComp, {
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
    query: 'How does connection pool sizing impact p99 latency?',
  })
  assert.equal(canReuseQuery, false, 'Custom query must bypass fast path')

  await explainer.explain({
    componentId: 'cmp-db',
    architecture: arch,
    focus: 'overview',
    query: 'How does connection pool sizing impact p99 latency?',
  })
  assert.equal(mockProvider.capturedPrompts.length, 1)
})

test('fast-path decision matrix: incomplete component context triggers retrieval and LLM generation', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
Generated explanation for bare component metadata.

## Architectural Integration
Isolated service component within system architecture.

## Evaluated Alternatives
- **Alternative 1**: Evaluated during system design.

## Key Trade-offs & Failure Modes
- Failure modes follow standard microservice operational profiles.
      `.trim(),
      citedIds: [],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()

  // Incomplete component: missing alternatives, missing trade-offs, missing rationale
  const bareComp = {
    id: 'cmp-bare',
    name: 'Bare Component',
    type: 'service' as const,
    description: 'Bare service with minimal metadata',
    rationale: '',
    alternatives: [],
    tradeOffs: [],
    citationIds: [],
  }
  const archWithBare: Architecture = {
    ...arch,
    components: [...arch.components, bareComp],
  }

  // 1. Focus: 'rationale' with empty rationale -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'rationale',
    }),
    false
  )

  // 2. Focus: 'trade-offs' with empty tradeOffs -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'trade-offs',
    }),
    false
  )

  // 3. Focus: 'alternatives' with empty alternatives -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'alternatives',
    }),
    false
  )

  // 4. Focus: 'failure-modes' with no associated risks -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'failure-modes',
    }),
    false
  )

  // 5. Focus: 'all' with incomplete fields -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'all',
    }),
    false
  )

  // 6. Focus: 'overview' with incomplete tradeOffs and alternatives -> false
  assert.equal(
    explainer.canReuseArchitectureContext(bareComp, {
      componentId: 'cmp-bare',
      architecture: archWithBare,
      focus: 'overview',
    }),
    false
  )

  // Explain triggers generation call
  await explainer.explain({
    componentId: 'cmp-bare',
    architecture: archWithBare,
    focus: 'all',
  })
  assert.equal(mockProvider.capturedPrompts.length, 1)
})

test('citation integrity: fabricated citation IDs in model output are filtered out and ungrounded tags are stripped', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL provides serializable ACID guarantees [CITE:chk-dynamo-001]. Fabricated engine claimed magic [CITE:fake-uuid-99999].

## Architectural Integration
Directly connected downstream from API gateway.

## Evaluated Alternatives
- **MySQL**: Evaluated for row replication.

## Key Trade-offs & Failure Modes
- Failover latency requires automated cluster coordinator.
      `.trim(),
      citedIds: ['chk-dynamo-001', 'fake-uuid-99999'],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()

  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )

  // Authentic citation preserved
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
  // Ungrounded fake citation tag stripped from explanation markdown
  assert.ok(!result.explanation.includes('[CITE:fake-uuid-99999]'))
  assert.ok(result.explanation.includes('[CITE:chk-dynamo-001]'))
})

test('citation integrity: empty model citations never fabricate fallback citations from component.citationIds', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
Pure architectural synthesis without direct citations from retrieved evidence.

## Architectural Integration
Integrated with application server instances.

## Evaluated Alternatives
- **Cassandra**: Evaluated but rejected.

## Key Trade-offs & Failure Modes
- Operational complexity of clustering.
      `.trim(),
      citedIds: [],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()

  // cmp-db has citationIds: ['cite-ddia-01'] in architecture, but the LLM did not cite anything
  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )

  assert.equal(result.citations.length, 0, 'No citations must be fabricated when model citedIds is empty')
  assert.ok(!result.explanation.includes('[CITE:'))
})

test('citation integrity: conflicting citation records prioritize fresh retrieval hydration', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
Explanation referencing Dynamo [CITE:chk-dynamo-001].

## Architectural Integration
Receives transactions from payment workers.

## Evaluated Alternatives
- **ScyllaDB**: Evaluated for C++ latency profile.

## Key Trade-offs & Failure Modes
- Hot partition bottleneck under unbalanced partition keys.
      `.trim(),
      citedIds: ['chk-dynamo-001'],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const archWithConflict = createSampleArchitecture({
    citations: [
      {
        id: 'chk-dynamo-001',
        documentId: 'old-doc-id',
        sourceTitle: 'Outdated Title',
        author: 'Unknown Author',
        snippet: 'Stale snippet from earlier generation',
        metadata: {
          canonicalUrl: 'https://example.com/outdated',
          sourceId: 'src-old',
          licensingTier: 'academic-fair-use',
        },
      },
    ],
  })

  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: archWithConflict, focus: 'overview' },
    { forceGeneration: true }
  )

  assert.equal(result.citations.length, 1)
  const resolved = result.citations[0]!
  assert.equal(resolved.id, 'chk-dynamo-001')
  // Fresh retrieval hydration metadata takes precedence
  assert.equal(resolved.author, 'ACM SOSP')
  assert.equal(resolved.sourceTitle, 'Amazon Dynamo: Highly Available Key-Value Store')
})

test('schema validation: malformed architecture citations in request trigger controlled INVALID_INPUT error', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const archWithMalformedCitation = createSampleArchitecture({
    citations: [
      {
        id: 'cite-malformed',
        documentId: '',
        sourceTitle: '',
        author: '',
        snippet: '',
        metadata: {
          canonicalUrl: 'invalid-url-not-http',
          sourceId: '',
          licensingTier: 'academic-fair-use',
        },
      } as any,
    ],
  })

  await assert.rejects(
    async () => {
      await explainer.explain({
        componentId: 'cmp-db',
        architecture: archWithMalformedCitation,
      })
    },
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal((err as any).code, 'INVALID_INPUT')
      return true
    }
  )
})

test('POST /api/component/explain rejects queries exceeding 1000 characters and enforces forceGeneration', async () => {
  const arch = createSampleArchitecture()

  // 1. Query exceeding 1000 chars is rejected with 400 INVALID_INPUT
  const oversizedQueryReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      query: 'a'.repeat(1001),
    }),
  })
  const oversizedRes = await POST(oversizedQueryReq)
  assert.equal(oversizedRes.status, 400)
  const oversizedBody = (await oversizedRes.json()) as any
  assert.equal(oversizedBody.success, false)
  assert.equal(oversizedBody.error?.code, 'INVALID_INPUT')

  // 2. Request with forceGeneration: true bypasses fast-path in route handler
  // (In test env without Cloudflare bindings, this correctly reaches createProductionExplainer and returns 503 SERVICE_UNAVAILABLE)
  const forceGenReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      componentId: 'cmp-db',
      architecture: arch,
      forceGeneration: true,
    }),
  })
  const forceGenRes = await POST(forceGenReq)
  assert.equal(forceGenRes.status, 503)
  const forceGenBody = (await forceGenRes.json()) as any
  assert.equal(forceGenBody.success, false)
  assert.equal(forceGenBody.error?.code, 'SERVICE_UNAVAILABLE')
})

test('buildExplanationFromArchitectureContext handles failure-modes and formats mitigations', () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  const response = explainer.buildExplanationFromArchitectureContext(
    targetComp,
    arch,
    'failure-modes'
  )

  assert.equal(response.componentId, 'cmp-db')
  assert.ok(response.explanation.includes('Failure Modes & Mitigations'))
  assert.ok(response.explanation.includes('Connection Exhaustion'))
  assert.ok(response.explanation.includes('HIGH'))
  assert.ok(response.explanation.includes('Deploy PgBouncer connection pooler.'))
})

test('citation provenance: distinct resolution of architecture-only citations versus freshly retrieved citations', async () => {
  const { retriever, vectorSearchProvider } = setupMockRetriever()
  const arch = createSampleArchitecture()

  // 1. Both architecture citations and freshly retrieved citations are cited
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL relies on ACID transactions [CITE:cite-ddia-01], whereas Dynamo sacrifices strict consistency for availability [CITE:chk-dynamo-001].

## Architectural Integration
Operates as core persistence engine receiving mutations from order service.

## Evaluated Alternatives
- **DynamoDB**: Evaluated but eventual consistency causes financial drift.

## Key Trade-offs & Failure Modes
- Vertical scaling limit on single writer instance.
      `.trim(),
      citedIds: ['cite-ddia-01', 'chk-dynamo-001'],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })

  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )

  // Exactly 2 citations resolved: 1 from architecture snapshot, 1 from active D1 retrieval
  assert.equal(result.citations.length, 2)
  const archCite = result.citations.find((c) => c.id === 'cite-ddia-01')
  const retrievalCite = result.citations.find((c) => c.id === 'chk-dynamo-001')

  assert.ok(archCite, 'Architecture citation cite-ddia-01 must be preserved')
  assert.equal(archCite.sourceTitle, 'Designing Data-Intensive Applications (2017)')
  assert.equal(archCite.metadata?.canonicalUrl, 'https://dataintensive.net')
  assert.equal(archCite.metadata?.provenance, 'architecture')

  assert.ok(retrievalCite, 'Freshly retrieved citation chk-dynamo-001 must be preserved')
  assert.equal(retrievalCite.sourceTitle, 'Amazon Dynamo: Highly Available Key-Value Store')
  assert.equal(retrievalCite.author, 'ACM SOSP')
  assert.equal(retrievalCite.metadata?.provenance, 'freshly-retrieved')

  // Both cite tags preserved in explanation text
  assert.ok(result.explanation.includes('[CITE:cite-ddia-01]'))
  assert.ok(result.explanation.includes('[CITE:chk-dynamo-001]'))

  // 2. Empty retrieval result with model citing an architecture citation
  vectorSearchProvider.search = async () => []
  const archOnlyProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL relies on ACID transactions [CITE:cite-ddia-01].

## Architectural Integration
Grounded within system topology as the authoritative relational database.

## Evaluated Alternatives
- **CockroachDB**: Evaluated for distributed consensus.

## Key Trade-offs & Failure Modes
- Multi-region replication latency requires read replica routing.
      `.trim(),
      citedIds: ['cite-ddia-01'],
    })
  )
  const explainerArchOnly = new ComponentExplainer({ retriever, generationProvider: archOnlyProvider })

  const archOnlyResult = await explainerArchOnly.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )

  assert.equal(archOnlyResult.citations.length, 1)
  assert.equal(archOnlyResult.citations[0]?.id, 'cite-ddia-01')
  assert.equal(archOnlyResult.citations[0]?.metadata?.provenance, 'architecture')
  // Transparent disclosure note appended because active retrieval query returned 0 chunks
  assert.ok(archOnlyResult.explanation.includes('Evidence Note'))
  assert.ok(archOnlyResult.explanation.includes('[CITE:cite-ddia-01]'))
})

test('request lifecycle: abort signal cleanly cancels pending component explanation requests', async () => {
  const controller = new AbortController()
  const arch = createSampleArchitecture()

  const pendingPromise = POST(
    new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        componentId: 'cmp-db',
        architecture: arch,
        focus: 'overview',
      }),
    })
  )

  // Abort immediately
  controller.abort()

  // In Node.js / Fetch, aborted requests reject with AbortError
  try {
    const res = await pendingPromise
    // If request completed before abort processed, response is valid HTTP 200
    assert.equal(res.status, 200)
  } catch (err: unknown) {
    assert.ok(err instanceof Error)
    assert.ok(err.name === 'AbortError' || err.message.includes('aborted'))
  }
})

test('fast-path explanations explicitly tag resolved citations with provenance architecture', () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()
  const targetComp = arch.components.find((c) => c.id === 'cmp-db')!

  const response = explainer.buildExplanationFromArchitectureContext(
    targetComp,
    arch,
    'overview'
  )

  assert.equal(response.componentId, 'cmp-db')
  assert.equal(response.citations.length, 1)
  assert.equal(response.citations[0]?.id, 'cite-ddia-01')
  assert.equal(response.citations[0]?.metadata?.provenance, 'architecture')
})

test('candidate citation resolution: inline [CITE:id] tags in JSON explanation are captured and verified even when citedIds array is empty', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    () => JSON.stringify({
      explanation: `
## Purpose & Fit
PostgreSQL relies on serializable transactions [CITE:chk-dynamo-001] and avoids fabricated claims [CITE:fake-uuid-999].

## Architectural Integration
Integrates with ingestion gateway and downstream accounting ledgers.

## Evaluated Alternatives
- **Redis**: In-memory cache evaluated only for transient state.

## Key Trade-offs & Failure Modes
- Connection pool limits require PgBouncer deployment.
      `.trim(),
      citedIds: [],
    })
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()

  const result = await explainer.explain(
    { componentId: 'cmp-db', architecture: arch, focus: 'overview' },
    { forceGeneration: true }
  )

  // Authentic inline tag chk-dynamo-001 is captured and resolved
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
  assert.equal(result.citations[0]?.metadata?.provenance, 'freshly-retrieved')
  assert.ok(result.explanation.includes('[CITE:chk-dynamo-001]'))

  // Fabricated inline tag is stripped
  assert.ok(!result.explanation.includes('[CITE:fake-uuid-999]'))
})

test('deep analysis request: custom user query bypasses fast path and embeds query into retrieval and prompt', async () => {
  const { retriever } = setupMockRetriever()
  const mockProvider = new CallbackGenerationProvider(
    (prompt) => {
      // Assert that custom query is embedded in the prompt delivered to the model
      assert.ok(prompt.userPrompt.includes('User Specific Question: How does write amplification impact SSD endurance under high throughput?'))
      return JSON.stringify({
        explanation: `
## Purpose & Fit
Write amplification causes SSD wear [CITE:chk-dynamo-001].

## Architectural Integration
Storage engine interfaces with NVMe SSD arrays.

## Evaluated Alternatives
- **B-Tree Engines**: Evaluated for lower write amplification on random updates.

## Key Trade-offs & Failure Modes
- High write volume accelerates drive endurance degradation.
        `.trim(),
        citedIds: ['chk-dynamo-001'],
      })
    }
  )
  const explainer = new ComponentExplainer({ retriever, generationProvider: mockProvider })
  const arch = createSampleArchitecture()

  const result = await explainer.explain({
    componentId: 'cmp-db',
    architecture: arch,
    query: 'How does write amplification impact SSD endurance under high throughput?',
  })

  assert.equal(result.componentId, 'cmp-db')
  assert.ok(result.explanation.includes('Write amplification'))
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'chk-dynamo-001')
})




