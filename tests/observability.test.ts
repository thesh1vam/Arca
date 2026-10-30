/**
 * Arca Observability, Request Correlation, Timing & Health Tests (Phase 11.2 Pass 2)
 *
 * Validates:
 * 1. Health endpoint response schema, cache headers, status semantics, and dependency reporting.
 * 2. Request correlation ID extraction, untrusted input sanitization, and fallback behavior.
 * 3. Structured JSON log emission, field compliance, and secret/PII redaction.
 * 4. Fault tolerance: Logging failures never alter or break API responses.
 * 5. Server-Timing and X-Request-Id header propagation across success and error paths.
 * 6. Exactly one completion event per handled request.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import { GET as handleHealthGet } from '../app/api/health/route.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import {
  classifyDependency,
  formatServerTiming,
  resolveRequestId,
  sanitizeLogErrorMessage,
  setLogSink,
  type StructuredLogEvent,
} from '../app/api/logger.ts'
import {
  ArchitectureGenerator,
  ComponentExplainer,
  ArchitectureQaEngine,
  GenerationProviderError,
  MockGenerationProvider,
} from '../generation/index.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
} from '../retrieval/index.ts'

function createSampleRequirements(overrides?: Partial<Requirements>): Requirements {
  return {
    id: 'req-sample-1',
    systemName: 'High-Throughput Telemetry Platform',
    description: 'Ingests, partitions, and persists real-time IoT metrics at 100k events/sec.',
    functionalRequirements: [
      { id: 'fn-1', description: 'Accept incoming telemetry over HTTPS and WebSocket', priority: 'must-have' },
      { id: 'fn-2', description: 'Persist time-series data in partitioned append-only storage', priority: 'must-have' },
    ],
    nonFunctionalRequirements: [
      { id: 'nfn-1', category: 'throughput', description: 'Ingest 100k events per second', target: '100,000 eps' },
      { id: 'nfn-2', category: 'latency', description: 'P99 ingestion latency under 50ms', target: '<50ms' },
    ],
    constraints: [
      { id: 'con-1', description: 'Deploy on Cloudflare Workers edge nodes', category: 'technical' },
    ],
    assumptions: ['Sensors transmit valid JSON payloads'],
    ...overrides,
  }
}

const MOCK_ARCHITECTURE: Architecture = {
  id: 'arch-test-1',
  title: 'Grounded Service',
  summary: 'Test service architecture',
  assumptions: ['High availability'],
  requirements: {
    id: 'req-1',
    systemName: 'Grounded Service',
    description: 'Test service architecture',
    functionalRequirements: [{ id: 'fn-1', description: 'Accept incoming requests', priority: 'must-have' }],
    nonFunctionalRequirements: [{ id: 'nfn-1', category: 'latency', description: 'P99 < 200ms' }],
    constraints: [{ id: 'c-1', description: 'Cloudflare Workers deployment', category: 'technical' }],
    assumptions: ['High availability'],
  },
  components: [
    {
      id: 'c1',
      name: 'API Gateway',
      type: 'gateway',
      description: 'Handles ingress traffic',
      rationale: 'Required for SSL termination and request routing',
      alternatives: [{ name: 'Direct microservice exposure', rationale: 'Exposes internal topology' }],
      tradeOffs: ['Single point of failure without multiple instances'],
      citationIds: ['cite-1'],
    },
  ],
  connections: [],
  dataFlows: [],
  risks: [],
  citations: [
    {
      id: 'cite-1',
      sourceTitle: 'System Design Literature',
      author: 'Author',
      snippet: 'Ingress routing snippet',
    },
  ],
}

function createTestRetriever(): SemanticRetriever {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  hydrationProvider.registerChunk({
    chunkId: 'chunk-1',
    documentId: 'doc-1',
    sourceId: 'src-1',
    sourceTitle: 'System Design Literature',
    canonicalUrl: 'https://example.com/literature',
    publisher: 'Publisher',
    sourceType: 'book',
    sectionHierarchy: ['Ingress'],
    topics: ['routing'],
    content: 'API gateways coordinate and throttle inbound service traffic.',
    contentHash: 'hash-1',
    charCount: 65,
    tokenCount: 16,
  })

  vectorSearchProvider.search = async () => [
    {
      id: 'chunk-1',
      score: 0.9,
    },
  ]

  return new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })
}

test('resolveRequestId: accepts valid untrusted X-Request-Id headers', () => {
  const req1 = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': 'req-abc-123_456.XYZ' },
  })
  assert.equal(resolveRequestId(req1), 'req-abc-123_456.XYZ')

  const reqTrimmed = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': '  valid-id-123  ' },
  })
  assert.equal(resolveRequestId(reqTrimmed), 'valid-id-123')
})

test('resolveRequestId: rejects invalid or oversized X-Request-Id and falls back', () => {
  // Oversized (> 64 chars)
  const longId = 'a'.repeat(65)
  const reqLong = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': longId },
  })
  const resolvedLong = resolveRequestId(reqLong)
  assert.notEqual(resolvedLong, longId)
  assert.match(resolvedLong, /^[0-9a-f-]{36}$/)

  // Invalid characters (spaces, injection chars)
  const reqInvalid = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': 'invalid id with spaces<script>' },
  })
  const resolvedInvalid = resolveRequestId(reqInvalid)
  assert.notEqual(resolvedInvalid, 'invalid id with spaces<script>')
  assert.match(resolvedInvalid, /^[0-9a-f-]{36}$/)

  // Empty string
  const reqEmpty = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': '   ' },
  })
  assert.match(resolveRequestId(reqEmpty), /^[0-9a-f-]{36}$/)
})

test('resolveRequestId: falls back to cf-ray before generating UUID', () => {
  const req = new Request('http://localhost/api/health', {
    headers: {
      'cf-ray': '8f1234abcd5678-EWR',
    },
  })
  assert.equal(resolveRequestId(req), '8f1234abcd5678-EWR')
})

test('formatServerTiming: formats W3C Server-Timing metrics correctly', () => {
  const timing = formatServerTiming({
    total: 124.56,
    retrieval: 45.12,
    gen: undefined,
  })
  assert.equal(timing, 'total;dur=124.6, retrieval;dur=45.1')

  const empty = formatServerTiming({})
  assert.equal(empty, '')
})

test('sanitizeLogErrorMessage: strips HTML, redacts bearer tokens, and internal UUIDs', () => {
  const rawGatewayHtml = '<html><head><title>504 Gateway Timeout</title></head><body><h1>Gateway Timeout</h1></body></html>'
  const sanitizedHtml = sanitizeLogErrorMessage(rawGatewayHtml)
  assert.ok(!sanitizedHtml.includes('<html>'))
  assert.ok(!sanitizedHtml.includes('<h1>'))
  assert.ok(sanitizedHtml.includes('504 Gateway Timeout'))

  const sensitiveMsg = 'Failed with token: Bearer secret_token_xyz123 and db 12345678-abcd-1234-abcd-123456789abc'
  const sanitizedSensitive = sanitizeLogErrorMessage(sensitiveMsg)
  assert.ok(!sanitizedSensitive.includes('secret_token_xyz123'))
  assert.ok(!sanitizedSensitive.includes('12345678-abcd-1234-abcd-123456789abc'))
  assert.ok(sanitizedSensitive.includes('Bearer [REDACTED]'))
  assert.ok(sanitizedSensitive.includes('[REDACTED_UUID]'))
})

test('classifyDependency: categorizes error messages into d1, vectorize, workers-ai, or runtime', () => {
  assert.equal(classifyDependency(new Error('Vectorize query failed')), 'vectorize')
  assert.equal(classifyDependency(new Error('D1 database connection reset')), 'd1')
  assert.equal(classifyDependency(new Error('Workers AI embedding failed')), 'workers-ai')
  assert.equal(classifyDependency(new Error('Inference token limit')), 'workers-ai')
  assert.equal(classifyDependency(new Error('Unknown memory fault')), 'runtime')
})

test('GET /api/health: returns valid schema, no-store cache header, and correlation ID', async () => {
  const req = new Request('http://localhost/api/health', {
    headers: { 'x-request-id': 'health-check-corr-1' },
  })

  const res = await handleHealthGet(req)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.headers.get('x-request-id'), 'health-check-corr-1')

  const body = (await res.json()) as {
    status: string
    service: string
    timestamp: string
    dependencies: {
      d1: string
      vectorize: string
      ai: string
    }
  }

  assert.equal(body.service, 'arca')
  assert.ok(body.status === 'ok' || body.status === 'degraded')
  assert.ok(typeof body.timestamp === 'string')
  assert.ok(body.dependencies.d1 === 'available' || body.dependencies.d1 === 'unconfigured')
  assert.ok(body.dependencies.vectorize === 'available' || body.dependencies.vectorize === 'unconfigured')
  assert.ok(body.dependencies.ai === 'available' || body.dependencies.ai === 'unconfigured')
})

function createValidGeneratedArchitectureJson(): string {
  return JSON.stringify({
    id: 'arch-telemetry-1',
    title: 'High-Throughput Telemetry Platform Architecture',
    summary: 'Edge-native telemetry ingestion and partitioned storage.',
    assumptions: ['Clients retry on 503', 'Payload size under 1MB'],
    components: [
      {
        id: 'cmp-edge-gateway',
        name: 'Cloudflare Worker Gateway',
        type: 'gateway',
        description: 'Terminates client connections and validates schemas at the edge.',
        rationale: 'Lowest latency edge termination without origin load.',
        alternatives: [{ name: 'Centralized ALB', rationale: 'Higher regional latency' }],
        tradeOffs: ['Memory limits per request'],
        citationIds: ['chunk-1'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
  })
}

test('API Handlers: POST /api/architecture/generate propagates X-Request-Id and Server-Timing on success', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: createValidGeneratedArchitectureJson(),
    })

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'test-gen-trace-001',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-request-id'), 'test-gen-trace-001')
    assert.match(res.headers.get('server-timing') ?? '', /^total;dur=\d+(\.\d+)?$/)

    // Exactly one log event emitted
    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'test-gen-trace-001')
    assert.equal(log.route, '/api/architecture/generate')
    assert.equal(log.outcome, 'success')
    assert.equal(log.statusCode, 200)
    assert.ok(log.durationMs >= 0)
    assert.equal(log.error, undefined)
  } finally {
    setLogSink(null)
  }
})

test('API Handlers: POST /api/qa propagates correlation headers and logs single client_error on invalid payload', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'qa-bad-input-trace',
      },
      body: JSON.stringify({
        question: '', // Empty question triggers 400
        architecture: MOCK_ARCHITECTURE,
      }),
    })

    const res = await handleQaRequest(req)
    assert.equal(res.status, 400)
    assert.equal(res.headers.get('x-request-id'), 'qa-bad-input-trace')
    assert.match(res.headers.get('server-timing') ?? '', /^total;dur=\d+(\.\d+)?$/)

    const body = (await res.json()) as { success: boolean; error: { code: string } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'INVALID_INPUT')

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'qa-bad-input-trace')
    assert.equal(log.route, '/api/qa')
    assert.equal(log.outcome, 'client_error')
    assert.equal(log.statusCode, 400)
    assert.equal(log.error?.code, 'INVALID_INPUT')
  } finally {
    setLogSink(null)
  }
})

test('API Handlers: POST /api/component/explain propagates correlation headers and logs server_error on provider outage', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const failingExplainer = new ComponentExplainer({
      retriever: createTestRetriever(),
      generationProvider: {
        modelId: 'mock-model',
        generate: async () => {
          throw new GenerationProviderError('Workers AI service connection timeout', 'SERVICE_UNAVAILABLE')
        },
      },
    })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'explain-outage-trace',
      },
      body: JSON.stringify({
        componentId: 'c1',
        architecture: MOCK_ARCHITECTURE,
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, failingExplainer)
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('x-request-id'), 'explain-outage-trace')
    assert.match(res.headers.get('server-timing') ?? '', /^total;dur=\d+(\.\d+)?$/)

    const body = (await res.json()) as { success: boolean; error: { code: string; statusCode: number } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(body.error.statusCode, 503)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'explain-outage-trace')
    assert.equal(log.route, '/api/component/explain')
    assert.equal(log.outcome, 'server_error')
    assert.equal(log.statusCode, 503)
    assert.equal(log.error?.code, 'SERVICE_UNAVAILABLE')
    assert.equal(log.error?.dependency, 'workers-ai')
  } finally {
    setLogSink(null)
  }
})

test('Logging failure does not alter or break HTTP API response', async () => {
  // Simulate a log sink that throws unexpectedly
  setLogSink(() => {
    throw new Error('Fatal logging subsystem failure')
  })

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: createValidGeneratedArchitectureJson(),
    })

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'fail-safe-logging-test',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    // Handler must succeed with HTTP 200 despite throwing logger
    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-request-id'), 'fail-safe-logging-test')
    const body = (await res.json()) as { success: boolean }
    assert.equal(body.success, true)
  } finally {
    setLogSink(null)
  }
})

test('Privacy assurance: user prompts and sensitive payloads are never in structured log events', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  const sensitivePrompt = 'TOP_SECRET_PROPRIETARY_FINANCIAL_ALGORITHM_QUERY'

  try {
    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'privacy-prompt-check',
      },
      body: JSON.stringify({
        question: sensitivePrompt,
        architecture: MOCK_ARCHITECTURE,
      }),
    })

    const engine = new ArchitectureQaEngine({
      retriever: createTestRetriever(),
      generationProvider: new MockGenerationProvider({
        mockResponse: 'This is a grounded answer.',
      }),
    })

    const res = await handleQaRequest(req, engine)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const serializedLog = JSON.stringify(events[0])
    assert.ok(
      !serializedLog.includes(sensitivePrompt),
      'Structured log event must never contain user questions or prompt text'
    )
  } finally {
    setLogSink(null)
  }
})
