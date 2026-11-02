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
import { handleGenerateRequest, accumulateUsage } from '../app/api/architecture/generate/handler.ts'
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
  extractResponseUsage,
  getSecondsUntilNextUtcMidnight,
  normalizeWorkersAiError,
  parseRetryAfter,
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

// ============================================================================
// Phase 11.5 Pass 2: Backend Quota Protection, Error Disambiguation & Usage Telemetry
// ============================================================================

test('Phase 11.5 Pass 2: getSecondsUntilNextUtcMidnight calculates dynamic time to 00:00 UTC', () => {
  // Test 1: Exactly 30 minutes before UTC midnight (23:30:00 UTC)
  const date1 = new Date(Date.UTC(2026, 10, 1, 23, 30, 0, 0))
  assert.equal(getSecondsUntilNextUtcMidnight(date1), 1800)

  // Test 2: Exactly 1 second past UTC midnight (00:00:01 UTC) -> 86399 seconds remaining
  const date2 = new Date(Date.UTC(2026, 10, 1, 0, 0, 1, 0))
  assert.equal(getSecondsUntilNextUtcMidnight(date2), 86399)

  // Test 3: Midnight exactly (00:00:00 UTC) -> 86400 seconds until next midnight
  const date3 = new Date(Date.UTC(2026, 10, 1, 0, 0, 0, 0))
  assert.equal(getSecondsUntilNextUtcMidnight(date3), 86400)

  // Test 4: Default parameter uses current system time and returns >= 1
  assert.ok(getSecondsUntilNextUtcMidnight() >= 1)
})

test('Phase 11.5 Pass 2.2: parseRetryAfter correctly handles delta seconds and HTTP-date formats with upper-bound clamp', () => {
  // 1. Delta-seconds format (positive)
  const headers = new Headers()
  headers.set('retry-after', '42')
  assert.equal(parseRetryAfter(headers), 42)
  assert.equal(parseRetryAfter({ 'retry-after': '60' }), 60)
  assert.equal(parseRetryAfter({ 'Retry-After': '120' }), 120)

  // 2. Delta-seconds rejection (zero, negative, non-numeric)
  assert.equal(parseRetryAfter(undefined), undefined)
  assert.equal(parseRetryAfter({}), undefined)
  assert.equal(parseRetryAfter({ 'retry-after': 'invalid' }), undefined)
  assert.equal(parseRetryAfter({ 'retry-after': '-5' }), undefined)
  assert.equal(parseRetryAfter({ 'retry-after': '0' }), undefined)
  assert.equal(parseRetryAfter({ 'retry-after': '   ' }), undefined)

  // 3. Delta-seconds upper bound clamping (max 604800s / 7 days)
  assert.equal(parseRetryAfter({ 'retry-after': '9999999' }), 604800)
  assert.equal(parseRetryAfter({ 'retry-after': '604801' }), 604800)
  assert.equal(parseRetryAfter({ 'retry-after': '604800' }), 604800)

  // 4. HTTP-date format with deterministic referenceTime
  const refTime = new Date('2026-11-01T12:00:00.000Z')
  // 2 minutes in the future
  assert.equal(
    parseRetryAfter({ 'retry-after': 'Sun, 01 Nov 2026 12:02:00 GMT' }, refTime),
    120
  )
  // Expired / past date
  assert.equal(
    parseRetryAfter({ 'retry-after': 'Sun, 01 Nov 2026 11:59:00 GMT' }, refTime),
    undefined
  )
  // Exact current time (0 remaining) -> undefined
  assert.equal(
    parseRetryAfter({ 'retry-after': 'Sun, 01 Nov 2026 12:00:00 GMT' }, refTime),
    undefined
  )
  // Far future date (> 7 days) -> clamped to 604800
  assert.equal(
    parseRetryAfter({ 'retry-after': 'Sun, 01 Nov 2030 12:00:00 GMT' }, refTime),
    604800
  )

  // 5. HTTP-date with default system time (relative dynamic assertion, non-brittle)
  const dynamicFutureDate = new Date(Date.now() + 60 * 1000).toUTCString()
  const parsedDynamic = parseRetryAfter({ 'retry-after': dynamicFutureDate })
  assert.ok(
    typeof parsedDynamic === 'number' && parsedDynamic >= 58 && parsedDynamic <= 61,
    `Expected ~60s, got ${parsedDynamic}`
  )

  const dynamicPastDate = new Date(Date.now() - 30 * 1000).toUTCString()
  assert.equal(parseRetryAfter({ 'retry-after': dynamicPastDate }), undefined)

  // 6. Malformed HTTP-date
  assert.equal(parseRetryAfter({ 'retry-after': 'Sun, 99 Nov 2026 99:99:99 GMT' }), undefined)
})

test('Phase 11.5 Pass 2.2: normalizeWorkersAiError strictly distinguishes daily neuron quota, upstream throttling, and generic errors', () => {
  // Case 1: Code 10016 with "Rate limit exceeded" -> MUST produce UPSTREAM_RATE_LIMITED (not QUOTA_EXHAUSTED)
  const binding10016Rate = new Error('Workers AI binding execution failed: 10016: Rate limit exceeded')
  const norm10016Rate = normalizeWorkersAiError(binding10016Rate)
  assert.equal(norm10016Rate.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(norm10016Rate.retryAfterSeconds, undefined)

  const rest10016Rate = { code: 10016, message: 'Rate limit exceeded' }
  const normRest10016Rate = normalizeWorkersAiError(rest10016Rate, 429)
  assert.equal(normRest10016Rate.code, 'UPSTREAM_RATE_LIMITED')

  // Case 2: Code 10016 with explicit daily Neuron exhaustion -> QUOTA_EXHAUSTED
  const binding10016Daily = new Error('Workers AI binding execution failed: 10016: Daily neuron quota exceeded')
  const norm10016Daily = normalizeWorkersAiError(binding10016Daily)
  assert.equal(norm10016Daily.code, 'QUOTA_EXHAUSTED')
  assert.ok(norm10016Daily.message.includes('00:00 UTC'))
  assert.ok(typeof norm10016Daily.retryAfterSeconds === 'number' && norm10016Daily.retryAfterSeconds > 0)
  assert.ok(typeof norm10016Daily.resetEpochSeconds === 'number' && norm10016Daily.resetEpochSeconds > Math.floor(Date.now() / 1000))

  const rest10016Daily = { code: 10016, message: 'Daily neuron allowance exhausted' }
  const normRest10016Daily = normalizeWorkersAiError(rest10016Daily)
  assert.equal(normRest10016Daily.code, 'QUOTA_EXHAUSTED')

  // Case 3: Explicit daily quota message without numeric code -> QUOTA_EXHAUSTED
  const errQuotaText = new Error('Daily quota exceeded for model @cf/meta/llama-3.3-70b-instruct-fp8-fast')
  const normQuotaText = normalizeWorkersAiError(errQuotaText)
  assert.equal(normQuotaText.code, 'QUOTA_EXHAUSTED')
  assert.ok(typeof normQuotaText.retryAfterSeconds === 'number' && normQuotaText.retryAfterSeconds > 0)

  // Case 4: Generic unrelated quota exceeded message -> MUST produce SERVICE_UNAVAILABLE (never QUOTA_EXHAUSTED)
  const errD1Quota = new Error('D1 database quota exceeded')
  const normD1Quota = normalizeWorkersAiError(errD1Quota)
  assert.equal(normD1Quota.code, 'SERVICE_UNAVAILABLE')

  const errGenericQuota = new Error('Quota exceeded')
  const normGenericQuota = normalizeWorkersAiError(errGenericQuota)
  assert.equal(normGenericQuota.code, 'SERVICE_UNAVAILABLE')

  const errStorageQuota = new Error('Vectorize storage quota reached')
  const normStorageQuota = normalizeWorkersAiError(errStorageQuota)
  assert.equal(normStorageQuota.code, 'SERVICE_UNAVAILABLE')

  // Case 5: Ordinary upstream HTTP 429 with and without Retry-After
  const transientErr = new Error('Workers AI generation failed (HTTP 429): Too Many Requests')
  const normTransientNoRetry = normalizeWorkersAiError(transientErr, 429)
  assert.equal(normTransientNoRetry.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(normTransientNoRetry.retryAfterSeconds, undefined)

  // With delta-seconds Retry-After
  const normTransientDelta = normalizeWorkersAiError(transientErr, 429, new Headers({ 'retry-after': '25' }))
  assert.equal(normTransientDelta.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(normTransientDelta.retryAfterSeconds, 25)

  // With HTTP-date Retry-After
  const futureHttpDate = new Date(Date.now() + 45 * 1000).toUTCString()
  const normTransientDate = normalizeWorkersAiError(transientErr, 429, { 'retry-after': futureHttpDate })
  assert.equal(normTransientDate.code, 'UPSTREAM_RATE_LIMITED')
  assert.ok(typeof normTransientDate.retryAfterSeconds === 'number' && normTransientDate.retryAfterSeconds >= 43)

  // Case 6: Model deprecation and timeout preserved as SERVICE_UNAVAILABLE
  assert.equal(normalizeWorkersAiError(new Error('5028: model deprecated')).code, 'SERVICE_UNAVAILABLE')
  assert.equal(normalizeWorkersAiError(new Error('Workers AI generation timed out after 60000ms')).code, 'SERVICE_UNAVAILABLE')
  assert.equal(normalizeWorkersAiError('Internal Server Error', 500).code, 'SERVICE_UNAVAILABLE')
})

test('Phase 11.5 Pass 2: extractResponseUsage safely extracts numeric token telemetry', () => {
  // 1. Standard OpenAI-compatible usage format
  const rawStandard = {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    usage: {
      prompt_tokens: 350,
      completion_tokens: 120,
      total_tokens: 470,
    },
  }
  const usageStandard = extractResponseUsage(rawStandard)
  assert.deepEqual(usageStandard, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 350,
    completionTokens: 120,
    totalTokens: 470,
  })

  // 2. Nested result.usage format with camelCase fallback
  const rawNested = {
    result: {
      usage: {
        promptTokens: 100,
        completionTokens: 50,
      },
    },
  }
  const usageNested = extractResponseUsage(rawNested, 'fallback-model-id')
  assert.deepEqual(usageNested, {
    model: 'fallback-model-id',
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150, // Automatically summed
  })

  // 3. Missing usage or non-numeric metadata: returns undefined without fabricating values
  assert.equal(extractResponseUsage(null), undefined)
  assert.equal(extractResponseUsage({ response: 'hello' }), undefined)
  assert.equal(extractResponseUsage({ usage: { prompt_tokens: 'invalid' } }), undefined)
  assert.equal(extractResponseUsage({ usage: {} }), undefined)
})

test('Phase 11.5 Pass 2: POST /api/architecture/generate handles QUOTA_EXHAUSTED with 429, Retry-After and preserves local remaining', async () => {
  const quotaProviderError = new GenerationProviderError(
    'Workers AI daily quota exhausted (resets at 00:00 UTC): 10016',
    'QUOTA_EXHAUSTED',
    1800,
    Math.floor(Date.now() / 1000) + 1800
  )

  const mockRetriever = createTestRetriever()
  const mockProvider = new MockGenerationProvider()
  mockProvider.setSimulatedError(quotaProviderError)

  const generator = new ArchitectureGenerator({
    retriever: mockRetriever,
    generationProvider: mockProvider,
  })

  const req = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'quota-generate-test',
    },
    body: JSON.stringify({
      requirements: createSampleRequirements(),
    }),
  })

  const res = await handleGenerateRequest(req, generator)
  assert.equal(res.status, 429)
  assert.equal(res.headers.get('retry-after'), '1800')

  // Crucial check: local application rate-limit remaining must NOT be falsely set to 0
  const remaining = Number(res.headers.get('x-ratelimit-remaining'))
  assert.ok(
    Number.isFinite(remaining) && remaining > 0,
    'X-RateLimit-Remaining must reflect local bucket remaining count, not 0'
  )

  const body = (await res.json()) as {
    success: boolean
    error: {
      code: string
      message: string
      statusCode: number
      retryAfterSeconds?: number
      resetEpochSeconds?: number
    }
  }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'QUOTA_EXHAUSTED')
  assert.equal(body.error.statusCode, 429)
  assert.equal(body.error.retryAfterSeconds, 1800)
  assert.ok(typeof body.error.resetEpochSeconds === 'number')
})

test('Phase 11.5 Pass 2: POST /api/architecture/generate handles UPSTREAM_RATE_LIMITED with and without upstream Retry-After', async () => {
  const mockRetriever = createTestRetriever()

  // Scenario A: Upstream 429 WITH Retry-After
  const upstreamLimitedWithRetry = new GenerationProviderError(
    'Workers AI upstream rate limit reached: Too Many Requests',
    'UPSTREAM_RATE_LIMITED',
    25
  )

  const providerWithRetry = new MockGenerationProvider()
  providerWithRetry.setSimulatedError(upstreamLimitedWithRetry)

  const genWithRetry = new ArchitectureGenerator({
    retriever: mockRetriever,
    generationProvider: providerWithRetry,
  })

  const reqA = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'upstream-rate-with-retry',
    },
    body: JSON.stringify({ requirements: createSampleRequirements() }),
  })

  const resA = await handleGenerateRequest(reqA, genWithRetry)
  assert.equal(resA.status, 429)
  assert.equal(resA.headers.get('retry-after'), '25')
  const bodyA = (await resA.json()) as { success: boolean; error: { code: string; retryAfterSeconds?: number } }
  assert.equal(bodyA.error.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(bodyA.error.retryAfterSeconds, 25)

  // Scenario B: Upstream 429 WITHOUT Retry-After: must NOT invent an arbitrary reset time
  const upstreamLimitedNoRetry = new GenerationProviderError(
    'Workers AI upstream rate limit reached: Too Many Requests',
    'UPSTREAM_RATE_LIMITED'
  )

  const providerNoRetry = new MockGenerationProvider()
  providerNoRetry.setSimulatedError(upstreamLimitedNoRetry)

  const genNoRetry = new ArchitectureGenerator({
    retriever: mockRetriever,
    generationProvider: providerNoRetry,
  })

  const reqB = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'upstream-rate-no-retry',
    },
    body: JSON.stringify({ requirements: createSampleRequirements() }),
  })

  const resB = await handleGenerateRequest(reqB, genNoRetry)
  assert.equal(resB.status, 429)
  assert.equal(resB.headers.get('retry-after'), null, 'Must not invent an arbitrary Retry-After header')
  const bodyB = (await resB.json()) as { success: boolean; error: { code: string; retryAfterSeconds?: number } }
  assert.equal(bodyB.error.code, 'UPSTREAM_RATE_LIMITED')
  assert.equal(bodyB.error.retryAfterSeconds, undefined)
})

test('Phase 11.5 Pass 2: Structured logging records numeric usage without sensitive prompt/content leakage', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider({
      mockResponse: createValidGeneratedArchitectureJson(),
    })
    mockProvider.setMockUsage({
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 412,
      completionTokens: 89,
      totalTokens: 501,
    })

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'numeric-usage-log-trace',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements({ description: 'Confidential corporate design requirement' }),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'numeric-usage-log-trace')
    assert.equal(log.outcome, 'success')

    // Usage must be captured accurately
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 412,
      completionTokens: 89,
      totalTokens: 501,
    })

    // Strict privacy assurance: log must NOT contain sensitive prompt or generated architecture text
    const serialized = JSON.stringify(log)
    assert.ok(!serialized.includes('Confidential corporate design requirement'))
    assert.ok(!serialized.includes('Mock Distributed Architecture'))
  } finally {
    setLogSink(null)
  }
})

test('Phase 11.5 Pass 2.2: accumulateUsage aggregates token counts and preserves model without fabricating values', () => {
  // 1. Initial usage (single inference)
  const initial = accumulateUsage(undefined, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 400,
    completionTokens: 100,
    totalTokens: 500,
  })
  assert.deepEqual(initial, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 400,
    completionTokens: 100,
    totalTokens: 500,
  })

  // 2. Full usage accumulation across two inference calls
  const accumulated = accumulateUsage(initial, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 450,
    completionTokens: 120,
    totalTokens: 570,
  })
  assert.deepEqual(accumulated, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 850,
    completionTokens: 220,
    totalTokens: 1070,
  })

  // 3. Partial usage in second call (missing completion/total tokens): must NOT present partial usage as total
  const partial = accumulateUsage(initial, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    promptTokens: 450,
  })
  assert.equal(partial.promptTokens, 850)
  assert.equal(partial.completionTokens, undefined)
  assert.equal(partial.totalTokens, undefined)

  // 4. Missing token metadata in second call (only model preserved)
  const missing = accumulateUsage(initial, {
    model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  })
  assert.equal(missing.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.equal(missing.promptTokens, undefined)
  assert.equal(missing.completionTokens, undefined)
  assert.equal(missing.totalTokens, undefined)
})

function createArchitectureJsonWithSelfConnection(): string {
  return JSON.stringify({
    id: 'arch-self-conn-1',
    title: 'Self Connection Test Architecture',
    summary: 'Architecture containing a self connection loop for recovery testing.',
    assumptions: ['Self connections are invalid and must be repaired'],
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
      {
        id: 'cmp-db',
        name: 'D1 Database',
        type: 'database',
        description: 'Relational ACID persistence for transactional data.',
        rationale: 'Strong consistency guarantees for critical entities.',
        alternatives: [{ name: 'KV', rationale: 'Eventual consistency only' }],
        tradeOffs: ['Single primary write limits'],
        citationIds: ['chunk-1'],
      },
    ],
    connections: [
      {
        id: 'conn-self-loop',
        sourceComponentId: 'cmp-edge-gateway',
        targetComponentId: 'cmp-edge-gateway',
        protocol: 'https',
        description: 'Invalid self loop triggering repair',
        isBidirectional: false,
        isAsync: false,
      },
      {
        id: 'conn-valid',
        sourceComponentId: 'cmp-edge-gateway',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'Query database',
        isBidirectional: false,
        isAsync: false,
      },
    ],
    dataFlows: [],
    risks: [],
  })
}

function createRepairedArchitectureJson(): string {
  return JSON.stringify({
    id: 'arch-repaired-1',
    title: 'Repaired Architecture',
    summary: 'Architecture without self connections.',
    assumptions: ['Repaired successfully'],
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
      {
        id: 'cmp-db',
        name: 'D1 Database',
        type: 'database',
        description: 'Relational ACID persistence for transactional data.',
        rationale: 'Strong consistency guarantees for critical entities.',
        alternatives: [{ name: 'KV', rationale: 'Eventual consistency only' }],
        tradeOffs: ['Single primary write limits'],
        citationIds: ['chunk-1'],
      },
    ],
    connections: [
      {
        id: 'conn-valid',
        sourceComponentId: 'cmp-edge-gateway',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'Query database',
        isBidirectional: false,
        isAsync: false,
      },
    ],
    dataFlows: [],
    risks: [],
  })
}

test('Phase 11.5 Pass 2.2 Regression: Structured logging accumulates usage across self-connection repair attempts', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider()

    // Configure sequence: Attempt 0 outputs self-connection; Attempt 1 outputs repaired architecture
    mockProvider.setMockResponses([
      createArchitectureJsonWithSelfConnection(),
      createRepairedArchitectureJson(),
    ])

    // Both initial generation and self-repair return usage metadata
    mockProvider.setMockUsageSequence([
      {
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        promptTokens: 400,
        completionTokens: 100,
        totalTokens: 500,
      },
      {
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        promptTokens: 450,
        completionTokens: 120,
        totalTokens: 570,
      },
    ])

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'accumulated-self-repair-log-trace',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'accumulated-self-repair-log-trace')
    assert.equal(log.outcome, 'success')

    // Telemetry must accumulate across both attempts (400+450, 100+120, 500+570)
    assert.deepEqual(log.usage, {
      model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      promptTokens: 850,
      completionTokens: 220,
      totalTokens: 1070,
    })
  } finally {
    setLogSink(null)
  }
})

test('Phase 11.5 Pass 2.2 Regression: Partial or missing usage across self-repair does not falsely claim a complete total', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider()

    // Configure sequence: Attempt 0 outputs self-connection; Attempt 1 outputs repaired architecture
    mockProvider.setMockResponses([
      createArchitectureJsonWithSelfConnection(),
      createRepairedArchitectureJson(),
    ])

    // Attempt 0 has complete usage; Attempt 1 has partial usage (promptTokens only, no completion or total)
    mockProvider.setMockUsageSequence([
      {
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        promptTokens: 400,
        completionTokens: 100,
        totalTokens: 500,
      },
      {
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        promptTokens: 450,
      },
    ])

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'partial-self-repair-log-trace',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'partial-self-repair-log-trace')
    assert.equal(log.outcome, 'success')

    // Prompt tokens are accumulated (400+450=850), but completionTokens and totalTokens must be undefined!
    assert.equal(log.usage?.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
    assert.equal(log.usage?.promptTokens, 850)
    assert.equal(log.usage?.completionTokens, undefined)
    assert.equal(log.usage?.totalTokens, undefined)
  } finally {
    setLogSink(null)
  }
})

test('Phase 11.5 Pass 2.2 Regression: Completely missing usage in self-repair omits token totals rather than claiming initial attempt as total', async () => {
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const mockRetriever = createTestRetriever()
    const mockProvider = new MockGenerationProvider({
      modelId: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    })

    mockProvider.setMockResponses([
      createArchitectureJsonWithSelfConnection(),
      createRepairedArchitectureJson(),
    ])

    // Attempt 0 has complete usage; Attempt 1 has NO usage metadata (undefined)
    mockProvider.setMockUsageSequence([
      {
        model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
        promptTokens: 400,
        completionTokens: 100,
        totalTokens: 500,
      },
      undefined,
    ])

    const generator = new ArchitectureGenerator({
      retriever: mockRetriever,
      generationProvider: mockProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-request-id': 'missing-self-repair-log-trace',
      },
      body: JSON.stringify({
        requirements: createSampleRequirements(),
      }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 200)

    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'missing-self-repair-log-trace')
    assert.equal(log.outcome, 'success')

    // Since Attempt 1 lacked usage metadata, the request total is unknown.
    // The aggregate must NOT present Attempt 0's 500 totalTokens as the total for both inferences!
    assert.equal(log.usage?.model, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
    assert.equal(log.usage?.promptTokens, undefined)
    assert.equal(log.usage?.completionTokens, undefined)
    assert.equal(log.usage?.totalTokens, undefined)
  } finally {
    setLogSink(null)
  }
})

