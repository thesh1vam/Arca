/**
 * Arca Rate Limiting & Resource Protection Tests (Phase 11.3 Pass 2)
 *
 * Validates:
 * 1. InMemoryRateLimiter sliding window tracking, burst limits, and remaining quota.
 * 2. Window reset, retry timing calculation, and deterministic Retry-After.
 * 3. Client IP extraction, spoof resistance, and independent key isolation.
 * 4. Bounded in-memory table size and automatic pruning.
 * 5. CloudflareNativeRateLimiter delegation and fail-safe fallback policy.
 * 6. Edge route integration: 429 response shape, headers, and structured logging.
 * 7. Verification that throttled requests never invoke downstream AI/DB providers.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  deriveClientKey,
  deriveNativeClientKey,
  extractClientIp,
  InMemoryRateLimiter,
  CloudflareNativeRateLimiter,
  createRateLimitErrorResponse,
  applyRateLimitHeaders,
  RATE_LIMIT_CONFIGS,
  resolveRateLimiter,
  type RateLimitBinding,
} from '../app/api/rate-limiter.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import { setLogSink, type StructuredLogEvent } from '../app/api/logger.ts'
import {
  ArchitectureGenerator,
  ComponentExplainer,
  ArchitectureQaEngine,
  MockGenerationProvider,
} from '../generation/index.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
} from '../retrieval/index.ts'

function createSampleRequirements(): Requirements {
  return {
    id: 'req-rate-1',
    systemName: 'High-Throughput Telemetry Platform',
    description: 'Ingests, partitions, and persists real-time IoT metrics at 100k events/sec.',
    functionalRequirements: [
      { id: 'fn-1', description: 'Accept incoming telemetry', priority: 'must-have' },
    ],
    nonFunctionalRequirements: [
      { id: 'nfn-1', category: 'latency', description: 'P99 < 50ms' },
    ],
    constraints: [
      { id: 'con-1', description: 'Edge nodes', category: 'technical' },
    ],
    assumptions: ['Valid JSON'],
  }
}

const MOCK_ARCHITECTURE: Architecture = {
  id: 'arch-rate-1',
  title: 'Rate Limited Architecture',
  summary: 'Test architecture',
  assumptions: ['High availability'],
  requirements: createSampleRequirements(),
  components: [
    {
      id: 'c1',
      name: 'API Gateway',
      type: 'gateway',
      description: 'Ingress router',
      rationale: 'SSL termination',
      alternatives: [],
      tradeOffs: [],
      citationIds: ['chunk-1'],
    },
  ],
  connections: [],
  dataFlows: [],
  risks: [],
  citations: [
    {
      id: 'cite-1',
      sourceTitle: 'Literature',
      author: 'Author',
      snippet: 'Ingress routing',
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

// ============================================================================
// 1. IN-MEMORY SLIDING WINDOW RATE LIMITER TESTS
// ============================================================================

test('InMemoryRateLimiter: allows requests below limit and decrements remaining quota', async () => {
  const limiter = new InMemoryRateLimiter()
  const config = { route: '/api/test', limit: 3, periodSeconds: 60 }
  const req = new Request('http://localhost/api/test', {
    headers: { 'cf-connecting-ip': '198.51.100.1' },
  })

  const dec1 = await limiter.check(req, config)
  assert.equal(dec1.allowed, true)
  assert.equal(dec1.remaining, 2)
  assert.equal(dec1.limit, 3)

  const dec2 = await limiter.check(req, config)
  assert.equal(dec2.allowed, true)
  assert.equal(dec2.remaining, 1)

  const dec3 = await limiter.check(req, config)
  assert.equal(dec3.allowed, true)
  assert.equal(dec3.remaining, 0)

  // 4th request must be rejected
  const dec4 = await limiter.check(req, config)
  assert.equal(dec4.allowed, false)
  assert.equal(dec4.remaining, 0)
  assert.ok(dec4.retryAfterSeconds > 0 && dec4.retryAfterSeconds <= 60)
})

test('InMemoryRateLimiter: isolates limits across distinct client keys', async () => {
  const limiter = new InMemoryRateLimiter()
  const config = { route: '/api/test', limit: 2, periodSeconds: 60 }

  const reqA = new Request('http://localhost/api/test', {
    headers: { 'cf-connecting-ip': '198.51.100.1' },
  })
  const reqB = new Request('http://localhost/api/test', {
    headers: { 'cf-connecting-ip': '198.51.100.2' },
  })

  await limiter.check(reqA, config)
  await limiter.check(reqA, config)
  const decA3 = await limiter.check(reqA, config)
  assert.equal(decA3.allowed, false) // Client A exhausted

  // Client B has fresh quota
  const decB1 = await limiter.check(reqB, config)
  assert.equal(decB1.allowed, true)
  assert.equal(decB1.remaining, 1)
})

test('InMemoryRateLimiter: bounds storage table and prunes expired entries', () => {
  const limiter = new InMemoryRateLimiter(2) // max 2 buckets
  const now = Date.now()

  // Add expired entry
  // @ts-expect-error accessing private for deterministic boundary test
  limiter.buckets.set('/api/test:old-client', [now - 150_000])
  // @ts-expect-error accessing private
  limiter.buckets.set('/api/test:active-client', [now - 10_000])

  limiter.prune(now)

  assert.equal(limiter.size, 1)
  // @ts-expect-error accessing private
  assert.equal(limiter.buckets.has('/api/test:active-client'), true)
  // @ts-expect-error accessing private
  assert.equal(limiter.buckets.has('/api/test:old-client'), false)
})

// ============================================================================
// 2. CLIENT KEY DERIVATION & SPOOF RESISTANCE
// ============================================================================

test('deriveClientKey: prefers trusted cf-connecting-ip header', () => {
  const req = new Request('http://localhost/api/test', {
    headers: {
      'cf-connecting-ip': '203.0.113.195',
      'x-forwarded-for': '10.0.0.1',
    },
  })
  const key = deriveClientKey(req, '/api/test')
  assert.equal(key, '/api/test:203.0.113.195')
})

test('deriveClientKey: sanitizes invalid IP formats and falls back safely', () => {
  const req = new Request('http://localhost/api/test', {
    headers: {
      'cf-connecting-ip': 'invalid-ip-with-malicious-characters-123456789012345678901234567890',
    },
  })
  const key = deriveClientKey(req, '/api/test')
  assert.equal(key, '/api/test:anonymous')
})

test('deriveClientKey: rejects spoofed or malformed x-forwarded-for safely', () => {
  const req = new Request('http://localhost/api/test', {
    headers: {
      'x-forwarded-for': 'attacker.inject.payload<script>',
    },
  })
  const key = deriveClientKey(req, '/api/test')
  assert.equal(key, '/api/test:anonymous')
})

test('InMemoryRateLimiter: sliding window reset restores quota once window expires', async () => {
  const limiter = new InMemoryRateLimiter()
  const config = { route: '/api/test-window', limit: 1, periodSeconds: 2 }
  const req = new Request('http://localhost/api/test-window', {
    headers: { 'cf-connecting-ip': '198.51.100.99' },
  })

  const dec1 = await limiter.check(req, config)
  assert.equal(dec1.allowed, true)

  const dec2 = await limiter.check(req, config)
  assert.equal(dec2.allowed, false)

  // Artificially age the timestamp past the 2-second window
  // @ts-expect-error accessing private buckets for deterministic timestamp test
  const timestamps = limiter.buckets.get('/api/test-window:198.51.100.99')
  if (timestamps) {
    timestamps[0] = Date.now() - 3000
  }

  // Next check must succeed as the previous hit slid out of the window
  const dec3 = await limiter.check(req, config)
  assert.equal(dec3.allowed, true)
  assert.equal(dec3.remaining, 0)
})

// ============================================================================
// 3. CLOUDFLARE NATIVE RATELIMITER BINDING & FAIL-SAFE POLICY
// ============================================================================

test('CloudflareNativeRateLimiter: delegates to native binding when available', async () => {
  let boundKey = ''
  const mockBinding: RateLimitBinding = {
    limit: async ({ key }) => {
      boundKey = key
      return { success: true }
    },
  }

  const nativeLimiter = new CloudflareNativeRateLimiter(mockBinding)
  const req = new Request('http://localhost/api/architecture/generate', {
    headers: { 'cf-connecting-ip': '198.51.100.42' },
  })

  const decision = await nativeLimiter.check(req, RATE_LIMIT_CONFIGS.architectureGenerate)
  assert.equal(decision.allowed, true)
  assert.equal(decision.source, 'native')
  assert.equal(boundKey, 'rate_limit:198.51.100.42')
})

test('CloudflareNativeRateLimiter: returns 429 decision when native binding reports limit exceeded', async () => {
  const mockBinding: RateLimitBinding = {
    limit: async () => ({ success: false }),
  }

  const nativeLimiter = new CloudflareNativeRateLimiter(mockBinding)
  const req = new Request('http://localhost/api/architecture/generate', {
    headers: { 'cf-connecting-ip': '198.51.100.42' },
  })

  const decision = await nativeLimiter.check(req, RATE_LIMIT_CONFIGS.architectureGenerate)
  assert.equal(decision.allowed, false)
  assert.equal(decision.remaining, 0)
  assert.equal(decision.retryAfterSeconds, 60)
  assert.equal(decision.source, 'native')
})

test('CloudflareNativeRateLimiter: fails safe to in-memory limiter when native binding throws', async () => {
  const mockBinding: RateLimitBinding = {
    limit: async () => {
      throw new Error('Cloudflare RateLimiter internal RPC error')
    },
  }

  const fallback = new InMemoryRateLimiter()
  const nativeLimiter = new CloudflareNativeRateLimiter(mockBinding, fallback)
  const req = new Request('http://localhost/api/qa', {
    headers: { 'cf-connecting-ip': '198.51.100.99' },
  })

  // Must not throw; must fall back to in-memory limiter
  const decision = await nativeLimiter.check(req, RATE_LIMIT_CONFIGS.qa)
  assert.equal(decision.allowed, true)
  assert.equal(decision.source, 'in-memory')
})

// ============================================================================
// 4. CANONICAL 429 RESPONSE & HEADER VERIFICATION
// ============================================================================

test('createRateLimitErrorResponse: formats canonical error envelope and headers', async () => {
  const decision = {
    allowed: false,
    limit: 5,
    remaining: 0,
    resetEpochSeconds: 1730160000,
    retryAfterSeconds: 45,
    clientKey: '/api/test:127.0.0.1',
    source: 'in-memory' as const,
  }

  const res = createRateLimitErrorResponse(decision)
  assert.equal(res.status, 429)
  assert.equal(res.headers.get('retry-after'), '45')
  assert.equal(res.headers.get('x-ratelimit-limit'), '5')
  assert.equal(res.headers.get('x-ratelimit-remaining'), '0')
  assert.equal(res.headers.get('x-ratelimit-reset'), '1730160000')
  assert.equal(res.headers.get('cache-control'), 'no-store')

  const body = (await res.json()) as { success: boolean; error: { code: string; statusCode: number; retryAfterSeconds: number } }
  assert.equal(body.success, false)
  assert.equal(body.error.code, 'RATE_LIMITED')
  assert.equal(body.error.statusCode, 429)
  assert.equal(body.error.retryAfterSeconds, 45)
})

test('applyRateLimitHeaders: injects limit and remaining headers into responses', () => {
  const baseRes = Response.json({ success: true, data: { ok: true } })
  const decision = {
    allowed: true,
    limit: 20,
    remaining: 17,
    resetEpochSeconds: 1730160000,
    retryAfterSeconds: 0,
    clientKey: '/api/test:127.0.0.1',
    source: 'in-memory' as const,
  }

  const annotated = applyRateLimitHeaders(baseRes, decision)
  assert.equal(annotated.headers.get('x-ratelimit-limit'), '20')
  assert.equal(annotated.headers.get('x-ratelimit-remaining'), '17')
  assert.equal(annotated.headers.get('x-ratelimit-reset'), '1730160000')
})

// ============================================================================
// 5. ROUTE INTEGRATION & SHORT-CIRCUIT BEHAVIOR (POST /api/*)
// ============================================================================

test('POST /api/architecture/generate: blocks after 5 requests and never invokes generator', async () => {
  const testLimiter = new InMemoryRateLimiter()
  let generatorInvocations = 0

  const mockRetriever = createTestRetriever()
  const mockProvider = new MockGenerationProvider({
    mockResponse: JSON.stringify({
      id: 'arch-telemetry-1',
      title: 'High-Throughput Telemetry Platform Architecture',
      summary: 'Edge-native telemetry ingestion and partitioned storage.',
      assumptions: ['Clients retry on 503'],
      components: [
        {
          id: 'cmp-edge-gateway',
          name: 'Cloudflare Worker Gateway',
          type: 'gateway',
          description: 'Terminates client connections.',
          rationale: 'Lowest latency edge termination.',
          alternatives: [],
          tradeOffs: [],
          citationIds: ['chunk-1'],
        },
      ],
      connections: [],
      dataFlows: [],
      risks: [],
    }),
  })

  const generator = new ArchitectureGenerator({
    retriever: mockRetriever,
    generationProvider: mockProvider,
  })

  // Wrap generate to track executions
  const origGenerate = generator.generate.bind(generator)
  generator.generate = async (req) => {
    generatorInvocations++
    return origGenerate(req)
  }

  const clientHeaders = {
    'content-type': 'application/json',
    'cf-connecting-ip': '203.0.113.10',
  }

  // Requests 1 through 5: succeed
  for (let i = 1; i <= 5; i++) {
    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({ requirements: createSampleRequirements() }),
    })

    const res = await handleGenerateRequest(req, generator, testLimiter)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('x-ratelimit-remaining'), String(5 - i))
  }
  assert.equal(generatorInvocations, 5)

  // Request 6: Must be rejected with HTTP 429
  const events: StructuredLogEvent[] = []
  setLogSink((line) => events.push(JSON.parse(line)))

  try {
    const req6 = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: { ...clientHeaders, 'x-request-id': 'rate-limit-blocked-trace' },
      body: JSON.stringify({ requirements: createSampleRequirements() }),
    })

    const res6 = await handleGenerateRequest(req6, generator, testLimiter)
    assert.equal(res6.status, 429)
    assert.equal(res6.headers.get('x-request-id'), 'rate-limit-blocked-trace')
    assert.ok(res6.headers.get('retry-after'))
    assert.equal(res6.headers.get('x-ratelimit-remaining'), '0')
    assert.match(res6.headers.get('server-timing') ?? '', /^total;dur=\d+(\.\d+)?$/)

    // Generator must NOT have been called for request 6
    assert.equal(generatorInvocations, 5)

    // Exactly one structured log event emitted with outcome: client_error and code: RATE_LIMITED
    assert.equal(events.length, 1)
    const log = events[0]
    assert.equal(log.requestId, 'rate-limit-blocked-trace')
    assert.equal(log.statusCode, 429)
    assert.equal(log.outcome, 'client_error')
    assert.equal(log.error?.code, 'RATE_LIMITED')
  } finally {
    setLogSink(null)
  }
})

test('POST /api/qa: enforces 15 requests per 60s limit', async () => {
  const testLimiter = new InMemoryRateLimiter()
  const engine = new ArchitectureQaEngine({
    retriever: createTestRetriever(),
    generationProvider: new MockGenerationProvider({
      mockResponse: 'Architecture response',
    }),
  })

  const clientHeaders = {
    'content-type': 'application/json',
    'cf-connecting-ip': '198.51.100.88',
  }

  for (let i = 1; i <= 15; i++) {
    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        question: `Question ${i}`,
        architecture: MOCK_ARCHITECTURE,
      }),
    })
    const res = await handleQaRequest(req, engine, testLimiter)
    assert.equal(res.status, 200)
  }

  // 16th request rejected
  const req16 = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      question: 'Question 16',
      architecture: MOCK_ARCHITECTURE,
    }),
  })
  const res16 = await handleQaRequest(req16, engine, testLimiter)
  assert.equal(res16.status, 429)
  assert.equal(res16.headers.get('x-ratelimit-remaining'), '0')
})

test('POST /api/component/explain: enforces 20 requests per 60s limit', async () => {
  const testLimiter = new InMemoryRateLimiter()
  const explainer = new ComponentExplainer({
    retriever: createTestRetriever(),
    generationProvider: new MockGenerationProvider({
      mockResponse: JSON.stringify({
        explanation: `
## Purpose & Fit
The gateway component manages edge traffic routing and client throttling.

## Architectural Integration
Integrates directly upstream from backend microservices over TLS.

## Evaluated Alternatives
- **Direct Edge Routing**: Evaluated but rejected for security boundaries.

## Key Trade-offs & Failure Modes
- Single point of edge failure without multi-region deployment.
        `.trim(),
        citedIds: [],
      }),
    }),
  })

  const clientHeaders = {
    'content-type': 'application/json',
    'cf-connecting-ip': '198.51.100.77',
  }

  for (let i = 1; i <= 20; i++) {
    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: clientHeaders,
      body: JSON.stringify({
        componentId: 'c1',
        architecture: MOCK_ARCHITECTURE,
        forceGeneration: true,
      }),
    })
    const res = await handleExplainRequest(req, explainer, testLimiter)
    assert.equal(res.status, 200)
  }

  // 21st request rejected
  const req21 = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: clientHeaders,
    body: JSON.stringify({
      componentId: 'c1',
      architecture: MOCK_ARCHITECTURE,
      forceGeneration: true,
    }),
  })
  const res21 = await handleExplainRequest(req21, explainer, testLimiter)
  assert.equal(res21.status, 429)
  assert.equal(res21.headers.get('x-ratelimit-remaining'), '0')
})

// ============================================================================
// 6. PHASE 11.5 PASS 3.2: SHARED NATIVE RATE LIMITING & FALLBACK SEMANTICS
// ============================================================================

test('Phase 11.5 Pass 3.2: CloudflareNativeRateLimiter enforces shared key across generation, QA, and explanation', async () => {
  const boundKeys: string[] = []
  const mockBinding: RateLimitBinding = {
    limit: async ({ key }) => {
      boundKeys.push(key)
      return { success: true }
    },
  }

  const nativeLimiter = new CloudflareNativeRateLimiter(mockBinding)
  const clientIp = '203.0.113.195'

  // Request 1: Generation route
  const genReq = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: { 'cf-connecting-ip': clientIp },
  })
  assert.equal(extractClientIp(genReq), clientIp)
  assert.equal(deriveNativeClientKey(clientIp), 'rate_limit:203.0.113.195')

  const genDec = await nativeLimiter.check(genReq, RATE_LIMIT_CONFIGS.architectureGenerate)
  assert.equal(genDec.allowed, true)
  assert.equal(genDec.source, 'native')
  assert.equal(genDec.limit, 25)
  assert.equal(genDec.clientKey, 'rate_limit:203.0.113.195')

  // Request 2: Q&A route
  const qaReq = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'cf-connecting-ip': clientIp },
  })
  const qaDec = await nativeLimiter.check(qaReq, RATE_LIMIT_CONFIGS.qa)
  assert.equal(qaDec.allowed, true)
  assert.equal(qaDec.source, 'native')
  assert.equal(qaDec.limit, 25)
  assert.equal(qaDec.clientKey, 'rate_limit:203.0.113.195')

  // Request 3: Component Explanation route
  const explainReq = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: { 'cf-connecting-ip': clientIp },
  })
  const expDec = await nativeLimiter.check(explainReq, RATE_LIMIT_CONFIGS.componentExplain)
  assert.equal(expDec.allowed, true)
  assert.equal(expDec.source, 'native')
  assert.equal(expDec.limit, 25)
  assert.equal(expDec.clientKey, 'rate_limit:203.0.113.195')

  // All three routes must target the EXACT same shared native key without route prefixes
  assert.deepEqual(boundKeys, [
    'rate_limit:203.0.113.195',
    'rate_limit:203.0.113.195',
    'rate_limit:203.0.113.195',
  ])
})

test('Phase 11.5 Pass 3.2: resolveRateLimiter resolves native binding in worker env and falls back in local env', () => {
  // Case 1: env with RATE_LIMITER binding -> resolves CloudflareNativeRateLimiter
  const mockBinding: RateLimitBinding = {
    limit: async () => ({ success: true }),
  }
  const workerEnv = { RATE_LIMITER: mockBinding }
  const limiter = resolveRateLimiter(workerEnv as any)
  assert.ok(limiter instanceof CloudflareNativeRateLimiter)
  assert.equal((limiter as CloudflareNativeRateLimiter).nativeLimit, 25)

  // Case 2: env without RATE_LIMITER binding -> resolves InMemoryRateLimiter
  const localEnv = {}
  const fallbackLimiter = resolveRateLimiter(localEnv as any)
  assert.ok(fallbackLimiter instanceof InMemoryRateLimiter)

  // Case 3: undefined env -> resolves InMemoryRateLimiter
  const undefLimiter = resolveRateLimiter(undefined)
  assert.ok(undefLimiter instanceof InMemoryRateLimiter)
})

test('Phase 11.5 Pass 3.2: CloudflareNativeRateLimiter delegates to in-memory fallback when client IP is missing', async () => {
  let nativeBindingInvoked = false
  const mockBinding: RateLimitBinding = {
    limit: async () => {
      nativeBindingInvoked = true
      return { success: true }
    },
  }

  const fallback = new InMemoryRateLimiter()
  const nativeLimiter = new CloudflareNativeRateLimiter(mockBinding, fallback)

  // Request without IP headers
  const reqNoIp = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
  })

  const decision = await nativeLimiter.check(reqNoIp, RATE_LIMIT_CONFIGS.architectureGenerate)
  // Must NOT invoke native binding with a shared rate_limit:anonymous key
  assert.equal(nativeBindingInvoked, false)
  // Must be handled by in-memory fallback
  assert.equal(decision.source, 'in-memory')
  assert.equal(decision.allowed, true)
  assert.equal(decision.limit, 5)
})

test('Phase 11.5 Pass 3.2: CloudflareNativeRateLimiter fails safe to in-memory fallback when native binding throws', async () => {
  const throwingBinding: RateLimitBinding = {
    limit: async () => {
      throw new Error('Cloudflare edge RateLimiter internal RPC timeout')
    },
  }

  const fallback = new InMemoryRateLimiter()
  const nativeLimiter = new CloudflareNativeRateLimiter(throwingBinding, fallback)

  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: { 'cf-connecting-ip': '198.51.100.88' },
  })

  // Must not throw; must gracefully fallback to in-memory limiter with route-specific config
  const decision = await nativeLimiter.check(req, RATE_LIMIT_CONFIGS.qa)
  assert.equal(decision.allowed, true)
  assert.equal(decision.source, 'in-memory')
  assert.equal(decision.limit, 15)
})

test('Phase 11.5 Pass 3.2: InMemoryRateLimiter maintains strict route-specific quotas per IP in local fallback', async () => {
  const limiter = new InMemoryRateLimiter()
  const clientIp = '198.51.100.99'

  // Saturate generation route (limit: 5)
  for (let i = 0; i < 5; i++) {
    const req = new Request('http://localhost/api/architecture/generate', {
      headers: { 'cf-connecting-ip': clientIp },
    })
    const dec = await limiter.check(req, RATE_LIMIT_CONFIGS.architectureGenerate)
    assert.equal(dec.allowed, true)
  }

  // 6th generation request must be blocked
  const genBlockedReq = new Request('http://localhost/api/architecture/generate', {
    headers: { 'cf-connecting-ip': clientIp },
  })
  const genBlockedDec = await limiter.check(genBlockedReq, RATE_LIMIT_CONFIGS.architectureGenerate)
  assert.equal(genBlockedDec.allowed, false)
  assert.equal(genBlockedDec.remaining, 0)

  // QA route for the same IP must NOT be blocked (independent route bucket in in-memory limiter)
  const qaReq = new Request('http://localhost/api/qa', {
    headers: { 'cf-connecting-ip': clientIp },
  })
  const qaDec = await limiter.check(qaReq, RATE_LIMIT_CONFIGS.qa)
  assert.equal(qaDec.allowed, true)
  assert.equal(qaDec.remaining, 14)
})

// ============================================================================
// 8. PHASE 11.6.2.1: NATIVE RATE LIMITER BINDING RESOLUTION & CONCURRENCY
// ============================================================================

test('Phase 11.6.2.1: resolveRateLimiter selects CloudflareNativeRateLimiter when RATE_LIMITER is available in CloudflareEnv', async () => {
  let queriedKey = ''
  const mockBinding: RateLimitBinding = {
    limit: async ({ key }) => {
      queriedKey = key
      return { success: true }
    },
  }

  const env = {
    RATE_LIMITER: mockBinding,
  }

  const limiter = resolveRateLimiter(env)
  assert.ok(limiter instanceof CloudflareNativeRateLimiter)
  assert.equal((limiter as CloudflareNativeRateLimiter).nativeLimit, 25)

  const req = new Request('http://localhost/api/architecture/generate', {
    headers: { 'cf-connecting-ip': '203.0.113.10' },
  })

  const decision = await limiter.check(req, RATE_LIMIT_CONFIGS.architectureGenerate)
  assert.equal(decision.allowed, true)
  assert.equal(decision.source, 'native')
  assert.equal(decision.clientKey, 'rate_limit:203.0.113.10')
  assert.equal(queriedKey, 'rate_limit:203.0.113.10')
})

test('Phase 11.6.2.1: resolveRateLimiter selects in-memory fallback when RATE_LIMITER is missing or malformed', async () => {
  // 1. undefined env
  const limiterUndef = resolveRateLimiter(undefined)
  assert.ok(limiterUndef instanceof InMemoryRateLimiter)

  // 2. empty env
  const limiterEmpty = resolveRateLimiter({})
  assert.ok(limiterEmpty instanceof InMemoryRateLimiter)

  // 3. malformed RATE_LIMITER without limit() function
  const limiterMalformed = resolveRateLimiter({ RATE_LIMITER: { notAFunction: true } })
  assert.ok(limiterMalformed instanceof InMemoryRateLimiter)

  // 4. null RATE_LIMITER
  const limiterNull = resolveRateLimiter({ RATE_LIMITER: null })
  assert.ok(limiterNull instanceof InMemoryRateLimiter)

  // Ensure fallback functions correctly
  const req = new Request('http://localhost/api/test', {
    headers: { 'cf-connecting-ip': '198.51.100.5' },
  })
  const decision = await limiterEmpty.check(req, { route: '/api/test', limit: 2, periodSeconds: 60 })
  assert.equal(decision.allowed, true)
  assert.equal(decision.source, 'in-memory')
})

test('Phase 11.6.2.1: CloudflareNativeRateLimiter executes concurrent requests with strict isolation and zero state leakage', async () => {
  const recordedCalls: { key: string; timestamp: number }[] = []
  const mockBinding: RateLimitBinding = {
    limit: async ({ key }) => {
      // Simulate asynchronous edge network delay (5-15ms)
      await new Promise((resolve) => setTimeout(resolve, Math.floor(Math.random() * 10) + 5))
      recordedCalls.push({ key, timestamp: Date.now() })
      // Reject client-2 specifically to test mixed outcomes in flight
      if (key.includes('198.51.100.2')) {
        return { success: false }
      }
      return { success: true }
    },
  }

  const limiter = new CloudflareNativeRateLimiter(mockBinding)

  // Launch 5 concurrent requests from different client IPs simultaneously
  const clientIps = [
    '198.51.100.1',
    '198.51.100.2',
    '198.51.100.3',
    '198.51.100.4',
    '198.51.100.5',
  ]

  const promises = clientIps.map(async (ip) => {
    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: { 'cf-connecting-ip': ip },
    })
    return limiter.check(req, RATE_LIMIT_CONFIGS.qa)
  })

  const decisions = await Promise.all(promises)

  // Verify that each request received its exact corresponding client key and correct outcome
  assert.equal(decisions.length, 5)

  // Client 1 (allowed)
  assert.equal(decisions[0]?.clientKey, 'rate_limit:198.51.100.1')
  assert.equal(decisions[0]?.allowed, true)
  assert.equal(decisions[0]?.source, 'native')

  // Client 2 (rejected)
  assert.equal(decisions[1]?.clientKey, 'rate_limit:198.51.100.2')
  assert.equal(decisions[1]?.allowed, false)
  assert.equal(decisions[1]?.retryAfterSeconds, 60)
  assert.equal(decisions[1]?.source, 'native')

  // Client 3 (allowed)
  assert.equal(decisions[2]?.clientKey, 'rate_limit:198.51.100.3')
  assert.equal(decisions[2]?.allowed, true)
  assert.equal(decisions[2]?.source, 'native')

  // Client 4 (allowed)
  assert.equal(decisions[3]?.clientKey, 'rate_limit:198.51.100.4')
  assert.equal(decisions[3]?.allowed, true)
  assert.equal(decisions[3]?.source, 'native')

  // Client 5 (allowed)
  assert.equal(decisions[4]?.clientKey, 'rate_limit:198.51.100.5')
  assert.equal(decisions[4]?.allowed, true)
  assert.equal(decisions[4]?.source, 'native')

  // Verify all 5 keys were independently dispatched to the binding
  assert.equal(recordedCalls.length, 5)
  const recordedKeySet = new Set(recordedCalls.map((c) => c.key))
  for (const ip of clientIps) {
    assert.ok(recordedKeySet.has(`rate_limit:${ip}`))
  }
})


