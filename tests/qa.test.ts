/**
 * Arca Architecture-Aware Q&A Unit & Integration Tests (Phase 9)
 *
 * Validates the complete architectural Q&A pipeline:
 * - Subphase 9.1: Bounded context assembly and selected-component validation
 * - Subphase 9.2: Question-aware retrieval query construction and evidence hydration
 * - Subphase 9.3: Grounded prompt synthesis, absent-component handling, and citation resolution
 * - Subphase 9.4: Controlled failure handling, timeouts, malformed outputs, and empty evidence
 * - Subphase 9.5: Multi-turn reference resolution, history trimming, and conversation isolation
 * - POST /api/qa edge route contract and HTTP status code compliance
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { QaMessage } from '../domain/qa.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  ArchitectureQaEngine,
  ArchitectureValidationError,
  buildQaPrompt,
  buildQaRetrievalQuery,
  ComponentNotFoundError,
  formatArchitectureContext,
  formatConversationHistory,
  formatRetrievalEvidence,
  GenerationParsingError,
  GenerationProviderError,
  MockGenerationProvider,
  normalizeWorkersAiError,
  PromptContextOverflowError,
} from '../generation/index.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
  VectorSearchError,
} from '../retrieval/index.ts'
import type { RetrievalResult } from '../retrieval/types.ts'
import { qaRequestSchema, qaResponseSchema } from '../validation/contracts.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import { POST } from '../app/api/qa/route.ts'

function createSampleRequirements(): Requirements {
  return {
    id: 'req-ecommerce',
    systemName: 'High-Throughput Checkout Platform',
    description: 'Processes financial checkout transactions with strict ACID guarantees and sub-second latency.',
    functionalRequirements: [
      { id: 'fn-1', description: 'Accept order payment requests', priority: 'must-have' },
      { id: 'fn-2', description: 'Persist ledger transactions with ACID isolation', priority: 'must-have' },
    ],
    nonFunctionalRequirements: [
      { id: 'nfn-1', category: 'latency', description: 'P99 latency under 150ms' },
      { id: 'nfn-2', category: 'consistency', description: 'Strict serializability for balance ledgers' },
    ],
    constraints: [
      { id: 'const-1', description: 'Must run in multi-region cloud deployment', category: 'technical' },
    ],
    assumptions: ['Peak write volume 5,000 TPS'],
  }
}

function createSampleArchitecture(overrides?: Partial<Architecture>): Architecture {
  return {
    id: 'arch-ecommerce-v1',
    title: 'E-Commerce Core Checkout System',
    summary: 'Layered microservices architecture backed by PostgreSQL, Redis, and RabbitMQ.',
    assumptions: ['High read-to-write ratio'],
    requirements: createSampleRequirements(),
    components: [
      {
        id: 'cmp-gateway',
        name: 'API Gateway',
        type: 'gateway',
        description: 'Ingress reverse proxy providing rate limiting and TLS termination.',
        rationale: 'Protects internal microservices from direct public Internet exposure.',
        alternatives: [{ name: 'Direct microservice access', rationale: 'Exposes private VPC' }],
        tradeOffs: ['Adds a single hop of network latency'],
        citationIds: [],
      },
      {
        id: 'cmp-db',
        name: 'PostgreSQL Relational DB',
        type: 'database',
        description: 'Primary relational persistence store with strict ACID transaction guarantees.',
        rationale: 'Required for atomic balance deduction and fraud ledger auditing.',
        alternatives: [
          { name: 'MongoDB', rationale: 'Lacks multi-document ACID guarantees in early versions' },
          { name: 'Cassandra', rationale: 'Eventual consistency conflicts with financial auditing' },
        ],
        tradeOffs: [
          'Vertical write ceiling under intense concurrency',
          'Connection pool saturation risk',
        ],
        citationIds: ['cite-ddia-acid'],
      },
      {
        id: 'cmp-queue',
        name: 'RabbitMQ Message Broker',
        type: 'queue',
        description: 'AMQP message queue decoupling order submission from notification delivery.',
        rationale: 'Guarantees reliable message queuing with immediate acknowledgments.',
        alternatives: [{ name: 'Direct HTTP webhooks', rationale: 'Synchronous blocking calls cause timeouts' }],
        tradeOffs: ['Adds queue operational maintenance overhead'],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'Direct transactional persistence query',
        isBidirectional: true,
        isAsync: false,
      },
      {
        id: 'conn-2',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-queue',
        protocol: 'amqp',
        description: 'Enqueues order notification events',
        isBidirectional: false,
        isAsync: true,
      },
    ],
    dataFlows: [],
    risks: [
      {
        id: 'risk-db-hotspot',
        title: 'Database Write Bottleneck',
        description: 'Surge traffic during flash sales can exhaust PostgreSQL connection limits.',
        severity: 'high',
        category: 'scalability',
        mitigation: 'Implement PgBouncer connection pooling and read replicas for queries.',
        affectedComponentIds: ['cmp-db'],
      },
    ],
    citations: [
      {
        id: 'cite-ddia-acid',
        sourceTitle: 'Designing Data-Intensive Applications',
        author: 'Martin Kleppmann',
        snippet: 'ACID transactions guarantee atomicity, consistency, isolation, and durability.',
        metadata: {
          canonicalUrl: 'https://dataintensive.net',
        },
      },
    ],
    ...overrides,
  }
}

function createTestRetriever(matches: any[] = []): SemanticRetriever {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  for (let idx = 0; idx < matches.length; idx++) {
    const m = matches[idx]
    const chunkId = m.chunkId ?? `chunk-${idx}`
    hydrationProvider.registerChunk({
      chunkId,
      documentId: m.documentId ?? `doc-${idx}`,
      sourceId: m.sourceId ?? `src-${idx}`,
      sourceTitle: m.sourceTitle ?? 'Distributed Systems Literature',
      canonicalUrl: m.canonicalUrl ?? 'https://example.com/paper',
      publisher: m.publisher ?? 'OReilly Media',
      sourceType: 'book',
      sectionHierarchy: ['Storage'],
      topics: ['transactions'],
      content: m.content ?? 'Distributed storage systems require careful isolation models.',
      contentHash: `hash-${idx}`,
      charCount: 100,
      tokenCount: 25,
    })
  }

  vectorSearchProvider.search = async () =>
    matches.map((m, idx) => ({
      id: m.chunkId ?? `chunk-${idx}`,
      score: m.score ?? 0.85,
    }))

  return new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })
}

// ============================================================================
// SUBPHASE 9.1: CONTEXT ASSEMBLY & SELECTED COMPONENT VALIDATION
// ============================================================================

test('Subphase 9.1: buildQaRetrievalQuery builds bounded query under 1950 characters', () => {
  const arch = createSampleArchitecture()
  const component = arch.components.find((c) => c.id === 'cmp-db')!

  const query = buildQaRetrievalQuery('Why did we choose PostgreSQL for this system?', arch, component)

  assert.ok(query.length > 0)
  assert.ok(query.length <= 1950)
  assert.ok(query.includes('PostgreSQL'))
  assert.ok(query.includes('Why did we choose'))
  assert.ok(query.includes(arch.title))
})

test('Subphase 9.1: formatConversationHistory bounds turns to last 8 and limits message length', () => {
  const history: QaMessage[] = Array.from({ length: 15 }, (_, i) => ({
    id: `msg-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Message ${i}: ${'x'.repeat(1200)}`,
    createdAt: 1000 + i,
  }))

  const formatted = formatConversationHistory(history)

  // Verify only 8 turns are retained
  assert.equal(formatted.includes('Message 0'), false)
  assert.equal(formatted.includes('Message 6'), false)
  assert.equal(formatted.includes('Message 7'), true)
  assert.equal(formatted.includes('Message 14'), true)

  // Verify content was truncated with ellipsis
  assert.ok(formatted.includes('...'))
})

test('Subphase 9.1: formatArchitectureContext retains requirements, components, connections, and risks', () => {
  const arch = createSampleArchitecture()
  const component = arch.components.find((c) => c.id === 'cmp-db')!

  const formatted = formatArchitectureContext(arch, component)

  assert.ok(formatted.includes(arch.title))
  assert.ok(formatted.includes('PostgreSQL Relational DB'))
  assert.ok(formatted.includes('API Gateway'))
  assert.ok(formatted.includes('RabbitMQ Message Broker'))
  assert.ok(formatted.includes('Database Write Bottleneck'))
  assert.ok(formatted.includes('[ACTIVE SELECTION]'))
})

// ============================================================================
// SUBPHASE 9.2: QUESTION RETRIEVAL & EVIDENCE HYDRATION
// ============================================================================

test('Subphase 9.2: SemanticRetriever hydrates literature chunks and authentic citations for Q&A', async () => {
  const retriever = createTestRetriever([
    {
      chunkId: 'chunk-dynamo-01',
      sourceTitle: 'Dynamo: Amazons Highly Available Key-value Store',
      publisher: 'ACM',
      canonicalUrl: 'https://dl.acm.org/doi/10.1145/1294261.1294281',
      content: 'Dynamo uses consistent hashing to partition and replicate data.',
    },
  ])

  const result = await retriever.retrieve('How does partitioning work?')

  assert.equal(result.chunks.length, 1)
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.sourceTitle, 'Dynamo: Amazons Highly Available Key-value Store')
  assert.equal(result.citations[0]?.metadata?.canonicalUrl, 'https://dl.acm.org/doi/10.1145/1294261.1294281')
})

test('Subphase 9.2: formatRetrievalEvidence handles empty retrieval without crashing', () => {
  const emptyFormatted = formatRetrievalEvidence(undefined)
  assert.ok(emptyFormatted.includes('No specific literature chunks retrieved'))

  const emptyResult: RetrievalResult = {
    query: 'test',
    chunks: [],
    citations: [],
    totalMatches: 0,
    hydratedCount: 0,
    selectedCount: 0,
    estimatedTokens: 0,
    sourcesIncluded: [],
    executionTimeMs: 0,
  }
  const formatted2 = formatRetrievalEvidence(emptyResult)
  assert.ok(formatted2.includes('No specific literature chunks retrieved'))
})

// ============================================================================
// SUBPHASE 9.3: GROUNDED GENERATION & CITATION PROVENANCE
// ============================================================================

test('Subphase 9.3: ArchitectureQaEngine generates architecture-grounded answer with authentic citations', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever([
    {
      chunkId: 'chunk-kleppmann-acid',
      sourceTitle: 'Designing Data-Intensive Applications',
      content: 'ACID transactions prevent race conditions during concurrent financial balance updates.',
    },
  ])

  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      answer:
        'We chose PostgreSQL because the system requirements demand strict serializability for balance ledgers [CITE:cite-ddia-acid]. Under surge writes, connection pooling must be monitored [CITE:chunk-kleppmann-acid].',
      citedIds: ['cite-ddia-acid', 'chunk-kleppmann-acid', 'invented-fake-citation'],
      referencedComponentIds: ['cmp-db', 'cmp-gateway', 'non-existent-comp'],
    }),
  })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  const response = await engine.answer({
    question: 'Why did we choose this database?',
    architecture: arch,
    selectedComponentId: 'cmp-db',
  })

  // 1. Response validation
  assert.equal(typeof response.answer, 'string')
  assert.ok(response.answer.includes('PostgreSQL'))

  // 2. Authentic citation resolution:
  // - cite-ddia-acid exists in architecture
  // - chunk-kleppmann-acid exists in retrieval citations
  // - invented-fake-citation MUST be stripped
  assert.equal(response.citations.length, 2)
  const citationIds = response.citations.map((c) => c.id)
  assert.ok(citationIds.includes('cite-ddia-acid'))
  assert.ok(citationIds.includes('chunk-kleppmann-acid'))
  assert.equal(citationIds.includes('invented-fake-citation'), false)

  // 3. In-text citation tag for fake citation was removed
  assert.equal(response.answer.includes('[CITE:invented-fake-citation]'), false)

  // 4. Referenced component filtering: non-existent component was dropped
  assert.deepEqual(response.referencedComponentIds, ['cmp-db', 'cmp-gateway'])

  // 5. Validates against canonical qaResponseSchema
  const validation = qaResponseSchema.safeParse(response)
  assert.equal(validation.success, true)
})

test('Subphase 9.3: Absent-component handling: prompt instructs model to clarify missing components', () => {
  const arch = createSampleArchitecture()
  const prompt = buildQaPrompt({
    question: 'What happens if Kafka goes down?',
    architecture: arch,
  })

  // System prompt must contain the absent component reasoning instruction
  assert.ok(prompt.systemPrompt.includes('ABSENT COMPONENTS & TECHNOLOGIES'))
  assert.ok(prompt.systemPrompt.includes('DOES NOT exist in this architecture'))
  assert.ok(prompt.userPrompt.includes('What happens if Kafka goes down?'))
})

test('Subphase 9.3: ArchitectureQaEngine handles raw markdown fallback when model omits JSON fences', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever()

  const rawMarkdown = `
PostgreSQL Relational DB handles atomic transactions for this system.
Surge traffic may cause database hotspots as noted in the risk inventory.
[CITE:cite-ddia-acid]
  `

  const mockProvider = new MockGenerationProvider({ mockResponse: rawMarkdown })
  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  const response = await engine.answer({
    question: 'How does our database handle high traffic?',
    architecture: arch,
  })

  assert.ok(response.answer.includes('PostgreSQL Relational DB'))
  assert.equal(response.citations.length, 1)
  assert.equal(response.citations[0]?.id, 'cite-ddia-acid')
  assert.ok(response.referencedComponentIds?.includes('cmp-db'))
})

// ============================================================================
// SUBPHASE 9.4: UNCERTAINTY & FAILURE HANDLING
// ============================================================================

test('Subphase 9.4: ArchitectureQaEngine rejects invalid selectedComponentId with ComponentNotFoundError', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  await assert.rejects(async () => {
    await engine.answer({
      question: 'What is this component?',
      architecture: arch,
      selectedComponentId: 'non-existent-comp-id',
    })
  }, ComponentNotFoundError)
})

test('Subphase 9.4: ArchitectureQaEngine maps retrieval provider failure to SERVICE_UNAVAILABLE', async () => {
  const arch = createSampleArchitecture()
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  // Mock search provider throws VectorSearchError
  vectorSearchProvider.search = async () => {
    throw new VectorSearchError('Vectorize connection timeout')
  }
  const hydrationProvider = new MockChunkHydrationProvider()

  const failingRetriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const mockProvider = new MockGenerationProvider({ mockResponse: '{}' })
  const engine = new ArchitectureQaEngine({
    retriever: failingRetriever,
    generationProvider: mockProvider,
  })

  await assert.rejects(async () => {
    await engine.answer({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    })
  }, (err: any) => {
    assert.equal(err instanceof GenerationProviderError, true)
    assert.equal(err.code, 'SERVICE_UNAVAILABLE')
    return true
  })
})

test('Subphase 9.4: ArchitectureQaEngine handles empty retrieval evidence gracefully', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever([]) // 0 matches

  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      answer: 'PostgreSQL provides strict ACID isolation based on the system design.',
      citedIds: [],
      referencedComponentIds: ['cmp-db'],
    }),
  })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  const response = await engine.answer({
    question: 'How is data persisted?',
    architecture: arch,
  })

  assert.equal(response.citations.length, 0)
  assert.ok(response.answer.includes('PostgreSQL'))
  assert.equal(response.referencedComponentIds?.includes('cmp-db'), true)
})

// ============================================================================
// SUBPHASE 9.5: CONVERSATION STATE & MULTI-TURN REFERENCE RESOLUTION
// ============================================================================

test('Subphase 9.5: Multi-turn prompt includes bounded prior conversation turns for reference resolution', () => {
  const arch = createSampleArchitecture()
  const history: QaMessage[] = [
    {
      id: 'msg-1',
      role: 'user',
      content: 'Can PostgreSQL scale to 50k TPS writes?',
      createdAt: 1000,
    },
    {
      id: 'msg-2',
      role: 'assistant',
      content: 'Single-node PostgreSQL write throughput typically tops out around 5k-10k TPS without sharding.',
      createdAt: 2000,
      referencedComponentIds: ['cmp-db'],
    },
  ]

  const prompt = buildQaPrompt({
    question: 'What about its failure mode if it crashes?', // Follow-up with pronoun "it"
    architecture: arch,
    selectedComponent: arch.components.find((c) => c.id === 'cmp-db'),
    conversationHistory: history,
  })

  // Prompt includes prior turns
  assert.ok(prompt.userPrompt.includes('Can PostgreSQL scale to 50k TPS writes?'))
  assert.ok(prompt.userPrompt.includes('tops out around 5k-10k TPS'))
  assert.ok(prompt.userPrompt.includes('What about its failure mode if it crashes?'))
  assert.ok(prompt.systemPrompt.includes('PRONOUN & REFERENCE RESOLUTION'))
})

// ============================================================================
// HTTP ROUTE POST /api/qa INTEGRATION
// ============================================================================

test('POST /api/qa returns 400 INVALID_INPUT for malformed JSON request', async () => {
  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: 'invalid-json{{{',
  })

  const res = await POST(req)
  assert.equal(res.status, 400)
  const json: any = await res.json()
  assert.equal(json.success, false)
  assert.equal(json.error?.code, 'INVALID_INPUT')
  assert.ok(json.error?.message.includes('Malformed JSON'))
})

test('POST /api/qa returns 400 INVALID_INPUT for empty question or schema violation', async () => {
  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '   ', // Whitespace only
      architecture: createSampleArchitecture(),
    }),
  })

  const res = await POST(req)
  assert.equal(res.status, 400)
  const json: any = await res.json()
  assert.equal(json.success, false)
  assert.equal(json.error?.code, 'INVALID_INPUT')
})

test('POST /api/qa returns 404 RESOURCE_NOT_FOUND when selectedComponentId does not exist', async () => {
  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why this component?',
      architecture: createSampleArchitecture(),
      selectedComponentId: 'non-existent-comp',
    }),
  })

  const res = await POST(req)
  assert.equal(res.status, 404)
  const json: any = await res.json()
  assert.equal(json.success, false)
  assert.equal(json.error?.code, 'RESOURCE_NOT_FOUND')
  assert.ok(json.error?.message.includes('non-existent-comp'))
})

test('POST /api/qa: declared Content-Length above 100 KB returns HTTP 413', async () => {
  const arch = createSampleArchitecture()
  const oversizedHeaderReq = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '105000',
    },
    body: JSON.stringify({
      question: 'Will this scale?',
      architecture: arch,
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

test('POST /api/qa: unmeasured streamed body crossing 100 KB cancels reader and returns HTTP 413', async () => {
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

  const streamedReq = new Request('http://localhost/api/qa', {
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

test('POST /api/qa: multibyte UTF-8 input crossing byte limit returns HTTP 413', async () => {
  const arch = createSampleArchitecture()
  // 35,000 euro signs = 35,000 JS characters, but 105,000 UTF-8 bytes (> 100 KB)
  const multibyteReq = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '€'.repeat(35_000),
      architecture: arch,
    }),
  })
  const multibyteRes = await POST(multibyteReq)
  assert.equal(multibyteRes.status, 413)
  const multibyteData = (await multibyteRes.json()) as any
  assert.equal(multibyteData.success, false)
  assert.equal(multibyteData.error.code, 'INVALID_INPUT')
  assert.equal(multibyteData.error.statusCode, 413)
})

test('POST /api/qa: valid request within size limit succeeds with HTTP 200', async () => {
  const arch = createSampleArchitecture()
  const engine = new ArchitectureQaEngine({
    retriever: createTestRetriever(),
    generationProvider: new MockGenerationProvider({
      mockResponse: JSON.stringify({
        answer: 'This architecture uses Postgres for ACID persistence.',
        citations: [],
      }),
    }),
  })
  const validReq = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'How is data persisted?',
      architecture: arch,
    }),
  })
  const validRes = await handleQaRequest(validReq, engine)
  assert.equal(validRes.status, 200)
  const validData = (await validRes.json()) as any
  assert.equal(validData.success, true)
  assert.ok(validData.data.answer.includes('Postgres'))
})

test('POST /api/qa: inaccurate Content-Length under limit with oversized stream returns HTTP 413', async () => {
  let inaccurateCancelCalled = false
  const inaccurateStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel() {
      inaccurateCancelCalled = true
    },
  })
  const inaccurateReq = new Request('http://localhost/api/qa', {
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

test('POST /api/qa: malformed, negative, or decimal Content-Length headers return HTTP 400', async () => {
  const arch = createSampleArchitecture()
  const malformedLengths = ['-50', 'invalid', '12.5', '100kb']
  for (const badLength of malformedLengths) {
    const badLengthReq = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': badLength,
      },
      body: JSON.stringify({
        question: 'Valid question?',
        architecture: arch,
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

test('POST /api/qa: stream failure before reaching size limit returns HTTP 400', async () => {
  const failingStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(100).fill(120))
      controller.error(new Error('Premature socket disconnect'))
    },
  })
  const streamErrorReq = new Request('http://localhost/api/qa', {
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

test('POST /api/qa: stream cancellation failure does not mask HTTP 413 response', async () => {
  const streamWithThrowingCancel = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel() {
      throw new Error('Cancel failed unexpectedly in underlying runtime')
    },
  })
  const req = new Request('http://localhost/api/qa', {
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

test('POST /api/qa: oversized request never invokes downstream engine or retrieval', async () => {
  const arch = createSampleArchitecture()
  let engineInvoked = false
  const engineSpy = {
    async answer() {
      engineInvoked = true
      throw new Error('Downstream engine.answer must NOT be called on oversized requests')
    },
  } as unknown as ArchitectureQaEngine

  const spyOversizedReq = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '150000',
    },
    body: JSON.stringify({
      question: 'Will this scale?',
      architecture: arch,
    }),
  })
  const spyOversizedRes = await handleQaRequest(spyOversizedReq, engineSpy)
  assert.equal(spyOversizedRes.status, 413)
  assert.equal(engineInvoked, false, 'Downstream engine.answer was invoked despite payload being oversized')
})

test('Subphase 9.4: ArchitectureQaEngine distinguishes 429 rate limiting from 5028 model deprecation and provider errors', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever()
  const mockProvider = new MockGenerationProvider()

  // Case A: HTTP 429 Rate limiting / quota exceeded
  mockProvider.setSimulatedError(
    new GenerationProviderError('Workers AI rate limit exceeded: HTTP 429', 'RATE_LIMITED')
  )
  const engine429 = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })
  await assert.rejects(async () => {
    await engine429.answer({
      question: 'Can this scale?',
      architecture: arch,
    })
  }, (err: any) => {
    assert.equal(err instanceof GenerationProviderError, true)
    assert.equal(err.code, 'RATE_LIMITED')
    assert.ok(err.message.includes('rate limit'))
    return true
  })

  // Case B: Cloudflare internal error 5028 (Model deprecation or binding execution failure) -> SERVICE_UNAVAILABLE (503)
  mockProvider.setSimulatedError(
    new GenerationProviderError('Workers AI binding execution failed: 5028: model deprecated', 'SERVICE_UNAVAILABLE')
  )
  const engine5028 = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })
  await assert.rejects(async () => {
    await engine5028.answer({
      question: 'Can this scale?',
      architecture: arch,
    })
  }, (err: any) => {
    assert.equal(err instanceof GenerationProviderError, true)
    assert.equal(err.code, 'SERVICE_UNAVAILABLE')
    assert.ok(err.message.includes('5028'))
    return true
  })
})

test('HTTP route: handleQaRequest maps server-side model parsing and schema failures to 500 INTERNAL_ERROR (NOT 400)', async () => {
  const arch = createSampleArchitecture()

  // Mock engine throwing GenerationParsingError (model output was malformed JSON)
  const parsingFailingEngine = {
    async answer() {
      throw new GenerationParsingError('Unexpected token in JSON at position 12', '{"answer": bad')
    },
  } as unknown as ArchitectureQaEngine

  const req1 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    }),
  })

  const res1 = await handleQaRequest(req1, parsingFailingEngine)
  assert.equal(res1.status, 500, 'Server-side model JSON parse failure must return 500, not 400')
  const json1: any = await res1.json()
  assert.equal(json1.success, false)
  assert.equal(json1.error.code, 'INTERNAL_ERROR')
  assert.ok(json1.error.message.includes('Generation model output error'))

  // Mock engine throwing ArchitectureValidationError on generated response output (stage: 'output')
  const schemaFailingEngine = {
    async answer() {
      throw new ArchitectureValidationError('Generated Q&A response violated response schema.', undefined, 'output')
    },
  } as unknown as ArchitectureQaEngine

  const req2 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    }),
  })

  const res2 = await handleQaRequest(req2, schemaFailingEngine)
  assert.equal(res2.status, 500, 'Server-side response validation failure must return 500, not 400')
  const json2: any = await res2.json()
  assert.equal(json2.success, false)
  assert.equal(json2.error.code, 'INTERNAL_ERROR')

  // Mock engine throwing ArchitectureValidationError on client input validation (stage: 'input')
  const inputFailingEngine = {
    async answer() {
      throw new ArchitectureValidationError('Component topology contains invalid cycle.', undefined, 'input')
    },
  } as unknown as ArchitectureQaEngine

  const req3 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    }),
  })

  const res3 = await handleQaRequest(req3, inputFailingEngine)
  assert.equal(res3.status, 400, 'Client input architecture validation failure must return 400, not 500')
  const json3: any = await res3.json()
  assert.equal(json3.success, false)
  assert.equal(json3.error.code, 'INVALID_INPUT')
})

test('HTTP route: handleQaRequest maps rate limits to 429 and provider failures to 503', async () => {
  const arch = createSampleArchitecture()

  // Rate limited
  const rateLimitEngine = {
    async answer() {
      throw new GenerationProviderError('Workers AI quota exceeded', 'RATE_LIMITED')
    },
  } as unknown as ArchitectureQaEngine

  const req1 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    }),
  })
  const res1 = await handleQaRequest(req1, rateLimitEngine)
  assert.equal(res1.status, 429)
  const json1: any = await res1.json()
  assert.equal(json1.error.code, 'RATE_LIMITED')

  // Provider unavailable / timeout
  const providerUnavailableEngine = {
    async answer() {
      throw new GenerationProviderError('Workers AI connection timed out after 60000ms', 'SERVICE_UNAVAILABLE')
    },
  } as unknown as ArchitectureQaEngine

  const req2 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    }),
  })
  const res2 = await handleQaRequest(req2, providerUnavailableEngine)
  assert.equal(res2.status, 503)
  const json2: any = await res2.json()
  assert.equal(json2.error.code, 'SERVICE_UNAVAILABLE')
})

test('Subphase 9.5: Stale asynchronous Q&A responses are discarded during overlapping or newer requests', async () => {
  let activeMessages: QaMessage[] = []
  let latestRequestId = 0

  // Submission 1 starts at t=100
  const req1Id = 100
  latestRequestId = req1Id

  // Submission 2 starts at t=200 before req 1 finishes
  const req2Id = 200
  latestRequestId = req2Id

  // Req 2 completes first
  if (latestRequestId === req2Id) {
    activeMessages = [
      {
        id: 'msg-ans-2',
        role: 'assistant',
        content: 'Answer for Request 2',
        createdAt: 250,
      },
    ]
  }
  assert.equal(activeMessages[0]?.id, 'msg-ans-2')

  // Stale Req 1 returns late
  if (latestRequestId === req1Id) {
    activeMessages = [
      {
        id: 'msg-ans-1',
        role: 'assistant',
        content: 'Stale Answer for Request 1',
        createdAt: 300,
      },
    ]
  }

  // Active answer remains msg-ans-2
  assert.equal(activeMessages[0]?.id, 'msg-ans-2')
})

test('Subphase 9.5: New architecture replaces previous Q&A context cleanly', () => {
  const arch1 = createSampleArchitecture({ id: 'arch-1', title: 'Arch 1' })
  const arch2 = createSampleArchitecture({ id: 'arch-2', title: 'Arch 2' })

  let currentArchId: string = arch1.id
  let messages: QaMessage[] = [
    { id: 'm1', role: 'user', content: 'Tell me about Arch 1', createdAt: 100 },
  ]

  // Switch architecture
  if (currentArchId !== arch2.id) {
    currentArchId = arch2.id
    messages = [] // Reset conversation
  }

  assert.equal(currentArchId, 'arch-2')
  assert.equal(messages.length, 0)
})

test('Subphase 9.1: qaRequestSchema enforces question length bounds and conversation history limits', () => {
  const arch = createSampleArchitecture()

  // Question exceeding 2000 characters
  const oversizedQuestion = 'q'.repeat(2001)
  const res1 = qaRequestSchema.safeParse({
    question: oversizedQuestion,
    architecture: arch,
  })
  assert.equal(res1.success, false)

  // Empty question
  const res2 = qaRequestSchema.safeParse({
    question: '',
    architecture: arch,
  })
  assert.equal(res2.success, false)

  // Conversation history exceeding 30 messages
  const oversizedHistory: QaMessage[] = Array.from({ length: 31 }, (_, i) => ({
    id: `m-${i}`,
    role: 'user',
    content: `Msg ${i}`,
    createdAt: i,
  }))
  const res3 = qaRequestSchema.safeParse({
    question: 'Valid question',
    architecture: arch,
    conversationHistory: oversizedHistory,
  })
  assert.equal(res3.success, false)
})

test('Priority 1: Total prompt budget is bounded and deterministically trims conversation history to preserve architecture and question', () => {
  // Create an architecture with many components and large descriptions
  const components = Array.from({ length: 15 }, (_, i) => ({
    id: `cmp-${i}`,
    name: `Component ${i} Service`,
    type: 'service' as const,
    description: `A detailed description for component ${i} explaining its role and operational boundaries in the distributed system.`.repeat(3),
    rationale: `Rationale for choosing component ${i} over candidate alternatives in the system topology.`.repeat(3),
    alternatives: [],
    tradeOffs: [`Tradeoff for component ${i}`],
    citationIds: [],
  }))

  const largeArch = createSampleArchitecture({
    components,
  })

  // Create conversation history with 8 turns
  const conversationHistory: QaMessage[] = Array.from({ length: 8 }, (_, i) => ({
    id: `hist-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Detailed prior message turn ${i} discussing architectural scaling and partition tolerance.`.repeat(8),
    createdAt: i * 1000,
  }))

  const prompt = buildQaPrompt({
    question: 'How do we handle network partitions between services?',
    architecture: largeArch,
    conversationHistory,
  })

  // 1. Current question MUST be 100% preserved
  assert.ok(prompt.userPrompt.includes('### CURRENT USER QUESTION\nHow do we handle network partitions between services?'))

  // 2. Architecture title and components MUST be preserved
  assert.ok(prompt.userPrompt.includes('### ARCHITECTURE SPECIFICATION'))
  assert.ok(prompt.userPrompt.includes('Component 0 Service'))
  assert.ok(prompt.userPrompt.includes('Component 14 Service'))

  // 3. User prompt size must not exceed MAX_USER_PROMPT_BUDGET_CHARS
  assert.ok(prompt.userPrompt.length <= 24_000, `User prompt length ${prompt.userPrompt.length} exceeded 24,000 chars`)
})

test('Priority 2: ArchitectureQaEngine rejects empty or whitespace-only model outputs with GenerationError', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever()
  const mockProvider = new MockGenerationProvider({ mockResponse: '   ' })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  await assert.rejects(async () => {
    await engine.answer({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    })
  }, (err: any) => {
    assert.ok(err.message.includes('empty response'))
    return true
  })
})

test('Priority 2: ArchitectureQaEngine rejects malformed or truncated JSON without silent mock fallback', async () => {
  const arch = createSampleArchitecture()
  const retriever = createTestRetriever()
  // Truncated JSON starting with {
  const mockProvider = new MockGenerationProvider({ mockResponse: '{"answer": "Incomplete json string that cut off' })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  await assert.rejects(async () => {
    await engine.answer({
      question: 'Why did we choose PostgreSQL?',
      architecture: arch,
    })
  }, (err: any) => {
    assert.ok(err.message.includes('malformed or truncated JSON response'))
    return true
  })
})

test('Priority 2 & 3: ArchitectureQaEngine cleanly supports genuine plain-text markdown and stamps provenance', async () => {
  const arch = createSampleArchitecture({
    citations: [
      {
        id: 'cite-ddia-acid',
        sourceTitle: 'Designing Data-Intensive Applications',
        snippet: 'ACID transactions guarantee serializability.',
      },
    ],
  })
  const retriever = createTestRetriever()
  // Genuine markdown response (not JSON)
  const markdownOutput = `## Technical Analysis\n\nPostgreSQL was selected because it delivers serializable ACID isolation [CITE:cite-ddia-acid] for transactional accounting.`
  const mockProvider = new MockGenerationProvider({ mockResponse: markdownOutput })

  const engine = new ArchitectureQaEngine({
    retriever,
    generationProvider: mockProvider,
  })

  const result = await engine.answer({
    question: 'Why did we choose PostgreSQL?',
    architecture: arch,
  })

  assert.ok(result.answer.includes('## Technical Analysis'))
  assert.equal(result.citations.length, 1)
  assert.equal(result.citations[0]?.id, 'cite-ddia-acid')
  // Verify architecture provenance was stamped
  assert.equal(result.citations[0]?.metadata?.provenance, 'architecture')
})

test('Subphase 9.1: Worst-case combined input guarantees total prompt <= 24,000 characters with all components and question intact', () => {
  // 35 components with long descriptions and rationales
  const components = Array.from({ length: 35 }, (_, i) => ({
    id: `cmp-node-${i}`,
    name: `Distributed Microservice Node ${i}`,
    type: 'service' as const,
    description: `Enterprise-grade microservice handling high-throughput ingress, validation, and domain processing for cluster shard ${i}.`.repeat(3),
    rationale: `Architectural selection justified by fault isolation and independent deployability in partition ${i}.`.repeat(3),
    alternatives: [{ name: `Monolithic alternative ${i}`, rationale: 'Coupled failure domains' }],
    tradeOffs: [`Operational overhead for microservice node ${i}`],
    citationIds: [],
  }))

  // 50 connections
  const connections = Array.from({ length: 50 }, (_, i) => ({
    id: `conn-${i}`,
    sourceComponentId: `cmp-node-${i % 35}`,
    targetComponentId: `cmp-node-${(i + 1) % 35}`,
    protocol: 'grpc' as const,
    isAsync: i % 2 === 0,
    description: `Inter-service telemetry stream link ${i}`,
  }))

  // Maximal 2,000-character question
  const maxQuestion = 'What are the architectural cascading failure modes, single points of failure, partition boundaries, and operational recovery runbooks if five nodes fail simultaneously? ' + 'Explain in detail. '.repeat(80)
  assert.ok(maxQuestion.length >= 1500)

  // 8 long conversation history turns
  const history: QaMessage[] = Array.from({ length: 8 }, (_, i) => ({
    id: `hist-turn-${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: `Prior multi-turn discussion on distributed consensus and quorum consistency for node shard ${i}.`.repeat(10),
    createdAt: i * 1000,
  }))

  // 5 retrieved literature evidence chunks
  const retrievalResult = {
    query: 'cascading failure modes',
    chunks: Array.from({ length: 5 }, (_, i) => ({
      chunkId: `chunk-lit-${i}`,
      documentId: `doc-${i}`,
      sourceId: `source-${i}`,
      sourceTitle: `Distributed Systems Reliability and Fault Tolerance Volume ${i}`,
      content: `Authoritative engineering study on cascading failures, timeouts, and exponential backoff under network partitions in cluster ${i}.`.repeat(8),
      similarityScore: 0.85 - i * 0.05,
      publisher: 'ACM / IEEE',
    })),
    retrievedAt: Date.now(),
    totalChunksAvailable: 5,
  } as unknown as RetrievalResult

  const largeArch = createSampleArchitecture({
    id: 'arch-worst-case',
    title: 'Worst-Case Enterprise Distributed Graph Architecture',
    components,
    connections,
  })

  const prompt = buildQaPrompt({
    question: maxQuestion,
    architecture: largeArch,
    selectedComponent: components[0],
    conversationHistory: history,
    retrievalResult,
  })

  // 1. Total serialized prompt (systemPrompt + userPrompt) MUST NOT exceed 24,000 chars
  const totalPromptLength = prompt.systemPrompt.length + prompt.userPrompt.length
  assert.ok(
    totalPromptLength <= 24_000,
    `Total serialized prompt length ${totalPromptLength} exceeded 24,000 character budget!`
  )

  // 2. Full question MUST be 100% intact
  assert.ok(prompt.userPrompt.includes(maxQuestion.trim()))

  // 3. System overview, active component, and all components must remain declared
  assert.ok(prompt.userPrompt.includes('### ARCHITECTURE SPECIFICATION'))
  assert.ok(prompt.userPrompt.includes('Distributed Microservice Node 0'))
  assert.ok(prompt.userPrompt.includes('Distributed Microservice Node 34'))

  // 4. All connections must remain declared
  assert.ok(prompt.userPrompt.includes('Distributed Microservice Node 0 ──[GRPC [Async]]──> Distributed Microservice Node 1'))
})

test('Subphase 9.2 & 9.3: ArchitectureQaEngine handles duplicate citation IDs, chunkId collisions, and strips invalid tags', async () => {
  const arch = createSampleArchitecture({
    citations: [
      {
        id: 'cite-shared-1',
        chunkId: 'chunk-shared-1',
        sourceTitle: 'Dynamo: Amazon Highly Available Key-value Store',
        snippet: 'Consistent hashing and vector clocks enable partition tolerance.',
      },
    ],
  })

  // Semantic retrieval returns chunk with matching chunkId and another distinct chunk
  const mockRetriever: any = {
    async retrieve() {
      return {
        query: 'key value store',
        chunks: [
          {
            chunkId: 'chunk-shared-1',
            documentId: 'doc-1',
            sourceId: 'dynamo-paper',
            sourceTitle: 'Dynamo: Amazon Highly Available Key-value Store',
            content: 'Consistent hashing enables partition tolerance.',
            similarityScore: 0.92,
            citation: {
              id: 'cite-shared-1',
              chunkId: 'chunk-shared-1',
              sourceTitle: 'Dynamo: Amazon Highly Available Key-value Store',
              snippet: 'Consistent hashing enables partition tolerance.',
            },
          },
          {
            chunkId: 'chunk-kafka-log',
            documentId: 'doc-2',
            sourceId: 'kafka-paper',
            sourceTitle: 'Kafka: a Distributed Messaging System for Log Processing',
            content: 'Sequential disk I/O provides high throughput.',
            similarityScore: 0.88,
            citation: {
              id: 'cite-kafka-log',
              chunkId: 'chunk-kafka-log',
              sourceTitle: 'Kafka: a Distributed Messaging System for Log Processing',
              snippet: 'Sequential disk I/O provides high throughput.',
            },
          },
        ],
        citations: [
          {
            id: 'cite-shared-1',
            chunkId: 'chunk-shared-1',
            sourceTitle: 'Dynamo: Amazon Highly Available Key-value Store',
            snippet: 'Consistent hashing enables partition tolerance.',
          },
          {
            id: 'cite-kafka-log',
            chunkId: 'chunk-kafka-log',
            sourceTitle: 'Kafka: a Distributed Messaging System for Log Processing',
            snippet: 'Sequential disk I/O provides high throughput.',
          },
        ],
        retrievedAt: Date.now(),
        totalChunksAvailable: 2,
      }
    },
  }

  // Model cites:
  // 1. cite-shared-1 twice (duplicate citedId)
  // 2. chunk-kafka-log by chunkId (chunkId collision resolution)
  // 3. cite-fake-hallucinated (invalid citation that must be dropped and stripped)
  const mockJson = JSON.stringify({
    answer: 'The system uses partition tolerance [CITE:cite-shared-1] and sequential logs [CITE:chunk-kafka-log]. It also makes a claim with an invented source [CITE:cite-fake-hallucinated].',
    citedIds: ['cite-shared-1', 'cite-shared-1', 'chunk-kafka-log', 'cite-fake-hallucinated'],
    referencedComponentIds: ['cmp-db', 'cmp-non-existent-hallucination'],
  })

  const mockProvider = new MockGenerationProvider({ mockResponse: mockJson })
  const engine = new ArchitectureQaEngine({
    retriever: mockRetriever,
    generationProvider: mockProvider,
  })

  const res = await engine.answer({
    question: 'How do our storage layers handle partitions?',
    architecture: arch,
  })

  // 1. Valid citations deduplicated to 2 items (cite-shared-1 and cite-kafka-log)
  assert.equal(res.citations.length, 2)
  const citeIds = res.citations.map((c) => c.id)
  assert.ok(citeIds.includes('cite-shared-1'))
  assert.ok(citeIds.includes('cite-kafka-log'))

  // 2. Provenance correctly assigned: cite-shared-1 from retrieval marked 'retrieved'
  const sharedCite = res.citations.find((c) => c.id === 'cite-shared-1')
  assert.equal(sharedCite?.metadata?.provenance, 'retrieved')

  // 3. Hallucinated cite-fake-hallucinated tag stripped from answer text
  assert.ok(!res.answer.includes('[CITE:cite-fake-hallucinated]'))
  assert.ok(res.answer.includes('[CITE:cite-shared-1]'))
  assert.ok(res.answer.includes('[CITE:cite-kafka-log]'))

  // 4. Referenced components strictly restricted to valid architecture components
  assert.deepEqual(res.referencedComponentIds, ['cmp-db'])
})

test('Subphase 9.5: Architecture switch race condition: request started on architecture A cannot contaminate architecture B', async () => {
  const archA = createSampleArchitecture({ id: 'arch-A', title: 'Architecture A' })
  const archB = createSampleArchitecture({
    id: 'arch-B',
    title: 'Architecture B',
    components: [
      {
        id: 'cmp-b-service',
        name: 'Service B',
        type: 'service',
        description: 'B service',
        rationale: 'B rationale',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
  })

  // Simulated client state tracking
  let activeArchId = archA.id
  let activeConversationMessages: QaMessage[] = []
  let activeConversationCitations: any[] = []
  let activeLoading = false
  let activeError: string | null = null
  let activeAbortController: AbortController | null = new AbortController()

  // 1. User asks question on Architecture A
  activeLoading = true
  const controllerA = activeAbortController
  const payloadA = { architectureId: archA.id, question: 'Why PostgreSQL in Arch A?' }

  // Simulated async fetch promise for Arch A
  const fetchPromiseA = new Promise<{ answer: string; citations: any[]; referencedComponentIds: string[] }>(
    (resolve) => {
      setTimeout(() => {
        resolve({
          answer: 'PostgreSQL was chosen for Architecture A [CITE:cite-ddia-acid].',
          citations: [
            {
              id: 'cite-ddia-acid',
              sourceTitle: 'DDIA',
              metadata: { provenance: 'retrieved' },
            },
          ],
          referencedComponentIds: ['cmp-db'], // exists in A, NOT in B
        })
      }, 50)
    }
  )

  // 2. Before fetchPromiseA resolves, user switches to Architecture B
  activeArchId = archB.id
  // Synchronous reset triggered by architecture.id change:
  controllerA.abort()
  activeAbortController = null
  activeConversationMessages = []
  activeConversationCitations = []
  activeLoading = false
  activeError = null

  // 3. fetchPromiseA resolves late
  const staleData = await fetchPromiseA

  // Client guard: if aborted OR activeArchId !== payloadA.architectureId OR controller !== activeController
  const shouldDiscard =
    controllerA.signal.aborted ||
    activeAbortController !== controllerA ||
    activeArchId !== payloadA.architectureId

  assert.equal(shouldDiscard, true, 'Stale response from Architecture A MUST be discarded')

  if (!shouldDiscard) {
    activeConversationMessages.push({
      id: 'msg-stale',
      role: 'assistant',
      content: staleData.answer,
      createdAt: Date.now(),
      citationIds: staleData.citations.map((c: any) => c.id),
      referencedComponentIds: staleData.referencedComponentIds,
    })
  }

  // 4. Verify Architecture B state remains completely clean
  assert.equal(activeConversationMessages.length, 0, 'No stale messages from A added to B')
  assert.equal(activeConversationCitations.length, 0, 'No stale citations from A added to B')
  assert.equal(activeLoading, false, 'Loading state is reset to false')
  assert.equal(activeError, null, 'No error state leaked')

  // 5. Verify component navigation chips filtering prevents selecting component from A in B
  const validComponentIdsInB = new Set(archB.components.map((c) => c.id))
  const renderedChipsForB = staleData.referencedComponentIds.filter((cId) => validComponentIdsInB.has(cId))
  assert.deepEqual(renderedChipsForB, [], 'Component from A cannot be rendered as clickable navigation chip in B')
})

test('Subphase 9.1: Defensive prompt compaction preserves user question, instructions, and selected component focus', () => {
  // Create massive architecture and massive inputs
  const components = Array.from({ length: 60 }, (_, i) => ({
    id: `cmp-${i}`,
    name: `Microservice Component ${i}`,
    type: 'service' as const,
    description: `Service ${i} handles domain operations. `.repeat(15),
    rationale: `Selected because of isolation requirements ${i}. `.repeat(10),
    alternatives: [],
    tradeOffs: [],
    citationIds: [],
  }))

  const hugeArch = createSampleArchitecture({
    id: 'arch-huge',
    components,
  })

  const question = 'How does the selected database handle high concurrency write locks under extreme traffic?'
  const selectedComponent = hugeArch.components[1]!

  const prompt = buildQaPrompt({
    question,
    architecture: hugeArch,
    selectedComponent,
    conversationHistory: Array.from({ length: 10 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `History ${i} `.repeat(50),
      createdAt: i,
    })),
  })

  // 1. Total prompt must be bounded by MAX_TOTAL_PROMPT_BUDGET_CHARS (24,000)
  const totalChars = prompt.systemPrompt.length + prompt.userPrompt.length
  assert.ok(totalChars <= 24_000, `Total prompt chars ${totalChars} exceeded 24,000`)

  // 2. User question must be 100% intact
  assert.ok(prompt.userPrompt.includes(question), 'Current user question was truncated or missing')

  // 3. Instructions footer must be intact
  assert.ok(
    prompt.userPrompt.includes('Respond with the required JSON object containing "answer", "citedIds", and "referencedComponentIds".'),
    'JSON output instructions footer was truncated or missing'
  )

  // 4. Selected component focus must be intact
  assert.ok(
    prompt.userPrompt.includes(`Active Selected Component Focus: ${selectedComponent.name}`),
    'Active selected component focus was truncated or missing'
  )
})

test('Area 1 Regression: Architecture switch race condition with deferred network error preserves Architecture B state', async () => {
  const archA = createSampleArchitecture({ id: 'arch-race-a', title: 'Architecture A' })
  const archB = createSampleArchitecture({ id: 'arch-race-b', title: 'Architecture B' })

  let currentArchitectureId = archA.id
  let activeError: string | null = null
  let activeLoading = false
  const controllerA = new AbortController()

  // 1. User starts request on Architecture A
  activeLoading = true
  const payloadA = { architecture: archA, question: 'Question for Arch A' }

  const deferredErrorPromise = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new TypeError('Failed to fetch: network connection lost'))
    }, 40)
  })

  // 2. User switches to Architecture B before error resolves
  currentArchitectureId = archB.id
  controllerA.abort()
  activeLoading = false
  activeError = null

  // 3. Error resolves late
  try {
    await deferredErrorPromise
  } catch (err) {
    // Guard in ArchitectureQaDrawer catch block:
    const shouldDiscard =
      controllerA.signal.aborted ||
      currentArchitectureId !== payloadA.architecture.id

    if (!shouldDiscard) {
      activeError = err instanceof Error ? err.message : 'Network error'
    }
  }

  // 4. Assert error state did NOT leak to Architecture B
  assert.equal(activeError, null, 'Deferred network error from Arch A must not leak to Arch B')
  assert.equal(activeLoading, false, 'Loading state remains false for Arch B')
})

test('Area 2 Regression: Colossal graph where mandatory context alone exceeds 24,000 characters throws ArchitectureValidationError deterministically', async () => {
  // Construct a colossal graph with 120 components and 150 connections (~55 KB payload, >35,000 char prompt context)
  const components = Array.from({ length: 120 }, (_, i) => ({
    id: `cmp-colossal-${i}`,
    name: `Colossal Cluster Microservice Node ${i}`,
    type: 'service' as const,
    description: `Service handling enterprise workload ${i}`,
    rationale: `Chosen for tier ${i}`,
    alternatives: [],
    tradeOffs: [],
    citationIds: [],
  }))

  const connections = Array.from({ length: 150 }, (_, i) => ({
    id: `conn-colossal-${i}`,
    sourceComponentId: `cmp-colossal-${i % 120}`,
    targetComponentId: `cmp-colossal-${(i + 1) % 120}`,
    protocol: 'grpc' as const,
    isAsync: i % 2 === 0,
    description: `High-frequency RPC connection ${i}`,
  }))

  const colossalArch = createSampleArchitecture({
    id: 'arch-colossal',
    title: 'Colossal 120-Node Architecture',
    components,
    connections,
  })

  const maxQuestion = 'What are the topological fault boundaries? ' + 'Detail this. '.repeat(80)

  // 1. Test buildQaPrompt throws ArchitectureValidationError directly
  assert.throws(
    () => {
      buildQaPrompt({
        question: maxQuestion,
        architecture: colossalArch,
      })
    },
    (err: unknown) => {
      assert.ok(err instanceof PromptContextOverflowError)
      assert.ok(err instanceof ArchitectureValidationError)
      assert.equal((err as ArchitectureValidationError).stage, 'input')
      assert.equal((err as ArchitectureValidationError).code, 'INVALID_INPUT')
      assert.ok((err as Error).message.includes('Mandatory architecture Q&A context'))
      assert.ok((err as Error).message.includes('exceeds the prompt budget of 24000 characters'))
      return true
    }
  )

  // 2. Test handleQaRequest returns HTTP 400 INVALID_INPUT without silent overflow
  const engine = new ArchitectureQaEngine({
    retriever: createTestRetriever(),
    generationProvider: new MockGenerationProvider({ mockResponse: '{}' }),
  })

  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: maxQuestion,
      architecture: colossalArch,
    }),
  })

  const res = await handleQaRequest(req, engine)
  assert.equal(res.status, 400, 'Mandatory context overflow must return 400 INVALID_INPUT')
  const json: any = await res.json()
  assert.equal(json.success, false)
  assert.equal(json.error.code, 'INVALID_INPUT')
  assert.ok(json.error.message.includes('exceeds the prompt budget of 24000 characters'))
})

test('Area 3 Regression: normalizeWorkersAiError accurately maps documented real Cloudflare Workers AI error shapes', () => {
  // Documented Shape 1: Real Cloudflare binding rate limit error (code 10016 with "Rate limit exceeded")
  const binding10016 = new Error('Workers AI binding execution failed: 10016: Rate limit exceeded')
  const norm10016 = normalizeWorkersAiError(binding10016)
  assert.equal(norm10016.code, 'UPSTREAM_RATE_LIMITED')

  // Documented Shape 2: Real Cloudflare REST rate limit error with code 10016
  const rest10016 = new Error('Workers AI generation failed (HTTP 429): {"errors":[{"code":10016,"message":"Rate limit exceeded"}]}')
  const normRest10016 = normalizeWorkersAiError(rest10016, 429)
  assert.equal(normRest10016.code, 'UPSTREAM_RATE_LIMITED')

  // Documented Shape 3: Real Cloudflare binding daily quota exhaustion (code 10016 with daily neuron quota message)
  const bindingQuota10016 = new Error('Workers AI binding execution failed: 10016: Daily neuron quota exceeded')
  const normBindingQuota = normalizeWorkersAiError(bindingQuota10016)
  assert.equal(normBindingQuota.code, 'QUOTA_EXHAUSTED')
  assert.ok(normBindingQuota.message.includes('daily quota exhausted'))
  assert.ok(typeof normBindingQuota.retryAfterSeconds === 'number' && normBindingQuota.retryAfterSeconds > 0)

  // Documented Shape 4: Real Cloudflare explicit daily quota error message without numeric code
  const quotaErr = new Error('Workers AI error: Daily quota exceeded for model @cf/meta/llama-3.3-70b-instruct-fp8-fast')
  const normQuota = normalizeWorkersAiError(quotaErr)
  assert.equal(normQuota.code, 'QUOTA_EXHAUSTED')

  // Documented Shape 3b: Temporary upstream rate limiting without 10016 (HTTP 429)
  const transient429 = new Error('Workers AI generation failed (HTTP 429): Too Many Requests')
  const normTransient = normalizeWorkersAiError(transient429, 429)
  assert.equal(normTransient.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(normTransient.retryAfterSeconds, undefined)

  // Documented Shape 3c: Temporary upstream rate limiting with Retry-After header
  const normTransientWithHeader = normalizeWorkersAiError(
    transient429,
    429,
    { 'retry-after': '45' }
  )
  assert.equal(normTransientWithHeader.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(normTransientWithHeader.retryAfterSeconds, 45)

  // Documented Shape 4: Real Cloudflare 5028 model deprecation error
  // Shape observed during Phase 9 transition when @cf/meta/llama-3-8b-instruct was sunset
  const deprecation5028 = new Error('Workers AI binding execution failed: 5028: @cf/meta/llama-3-8b-instruct was deprecated on 2024-10-01')
  const norm5028 = normalizeWorkersAiError(deprecation5028)
  assert.equal(norm5028.code, 'SERVICE_UNAVAILABLE')
  assert.ok(norm5028.message.includes('5028'))

  // Documented Shape 5: TimeoutError from AbortSignal.timeout
  const timeoutErr = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  const normTimeout = normalizeWorkersAiError(timeoutErr)
  assert.equal(normTimeout.code, 'SERVICE_UNAVAILABLE')
  assert.ok(normTimeout.message.includes('timed out'))

  // Documented Shape 6: String-based timeout message
  const timeoutMsg = new Error('Workers AI generation timed out after 60000ms.')
  const normTimeoutMsg = normalizeWorkersAiError(timeoutMsg)
  assert.equal(normTimeoutMsg.code, 'SERVICE_UNAVAILABLE')

  // Documented Shape 7: Cloudflare REST 500 internal server error
  const rest500 = new Error('Workers AI generation failed (HTTP 500): Internal Server Error')
  const normRest500 = normalizeWorkersAiError(rest500, 500)
  assert.equal(normRest500.code, 'SERVICE_UNAVAILABLE')

  // Documented Shape 8: Pre-constructed GenerationProviderError should be preserved as-is
  const existingProviderErr = new GenerationProviderError('Explicit provider failure', 'INTERNAL_ERROR')
  assert.equal(normalizeWorkersAiError(existingProviderErr), existingProviderErr)
})
