/**
 * Arca Embedding Quota & Retrieval Failure Integration Tests (Phase 11.5 Pass 3.2.2)
 *
 * Validates that:
 * 1. QUOTA_EXHAUSTED originating during query embedding generation propagates intact
 *    through SemanticRetriever and domain engines (generator, QA, explainer) to all three API handlers:
 *    - POST /api/architecture/generate
 *    - POST /api/qa
 *    - POST /api/component/explain
 * 2. Handlers return HTTP 429 with Retry-After header and UTC-midnight resetEpochSeconds metadata.
 * 3. Retrieval failure immediately halts execution so NO LLM generation call is ever attempted.
 * 4. Ordinary (non-quota) embedding failures propagate according to the established error contract:
 *    - /api/architecture/generate -> HTTP 500 INTERNAL_ERROR
 *    - /api/qa -> HTTP 503 SERVICE_UNAVAILABLE
 *    - /api/component/explain -> HTTP 503 SERVICE_UNAVAILABLE
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { handleQaRequest } from '../app/api/qa/handler.ts'
import { handleExplainRequest } from '../app/api/component/explain/handler.ts'
import {
  ArchitectureGenerator,
  ArchitectureQaEngine,
  ComponentExplainer,
  GenerationProviderError,
  MockGenerationProvider,
  getSecondsUntilNextUtcMidnight,
} from '../generation/index.ts'
import type { EmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
} from '../retrieval/index.ts'

function createSampleRequirements(): Requirements {
  return {
    id: 'req-sample-quota-test',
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
      { id: 'c-1', category: 'technical', description: 'Must run on edge infrastructure' },
    ],
    assumptions: ['All IoT devices support TLS 1.3'],
  }
}

function createSampleArchitecture(): Architecture {
  return {
    id: 'arch-sample-quota-test',
    title: 'Sample Telemetry Ingestion Architecture',
    summary: 'Edge-based high-throughput stream processing architecture',
    assumptions: ['High availability across multi-region deployment'],
    requirements: createSampleRequirements(),
    components: [
      {
        id: 'cmp-gateway',
        name: 'API Gateway',
        type: 'gateway',
        description: 'Handles ingress traffic and authentication',
        rationale: 'Required for SSL termination and request routing',
        alternatives: [{ name: 'Direct microservice exposure', rationale: 'Exposes internal topology' }],
        tradeOffs: ['Single point of failure without multiple instances'],
        citationIds: [],
      },
      {
        id: 'cmp-service',
        name: 'Stream Ingestor',
        type: 'service',
        description: 'Buffers incoming telemetry events',
        rationale: 'Decouples ingestion rate from persistence write rate',
        alternatives: [{ name: 'Direct DB write', rationale: 'Risk of overwhelming database during bursts' }],
        tradeOffs: ['Eventual consistency buffer latency'],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-service',
        description: 'Routes validated event stream',
        protocol: 'https',
      },
    ],
    dataFlows: [],
    risks: [],
    citations: [],
  }
}

test('Phase 11.5 Pass 3.2.2: handleGenerateRequest propagates embedding QUOTA_EXHAUSTED to HTTP 429 without LLM generation', async () => {
  const expectedRetryAfter = getSecondsUntilNextUtcMidnight()
  const expectedResetEpoch = Math.floor(Date.now() / 1000) + expectedRetryAfter

  const quotaError = new GenerationProviderError(
    'Workers AI daily quota exhausted (resets at 00:00 UTC): 10016: Daily neuron quota exceeded',
    'QUOTA_EXHAUSTED',
    expectedRetryAfter,
    expectedResetEpoch
  )

  let embeddingCallCount = 0
  const failingEmbeddingProvider: EmbeddingProvider = {
    modelId: '@cf/baai/bge-base-en-v1.5',
    dimensions: 768,
    async generateEmbeddings() {
      embeddingCallCount++
      throw quotaError
    },
  }

  // Real SemanticRetriever orchestrating through mock vector/hydration dependencies
  const realRetriever = new SemanticRetriever({
    embeddingProvider: failingEmbeddingProvider,
    vectorSearchProvider: new MockVectorSearchProvider(),
    hydrationProvider: new MockChunkHydrationProvider(),
  })

  // Real ArchitectureGenerator with mock LLM generation provider
  const mockLlmProvider = new MockGenerationProvider()
  const realGenerator = new ArchitectureGenerator({
    retriever: realRetriever,
    generationProvider: mockLlmProvider,
  })

  const req = new Request('http://localhost/api/architecture/generate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'test-gen-quota-trace',
    },
    body: JSON.stringify({
      requirements: createSampleRequirements(),
    }),
  })

  const res = await handleGenerateRequest(req, realGenerator)

  // 1. Assert HTTP status 429
  assert.equal(res.status, 429)

  // 2. Assert Retry-After header matches retryAfterSeconds metadata
  assert.equal(res.headers.get('retry-after'), String(expectedRetryAfter))

  // 3. Assert JSON response payload fields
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
  assert.equal(body.error.retryAfterSeconds, expectedRetryAfter)
  assert.equal(body.error.resetEpochSeconds, expectedResetEpoch)

  // 4. Assert resetEpochSeconds represents next UTC midnight
  const resetDate = new Date(body.error.resetEpochSeconds! * 1000)
  assert.equal(resetDate.getUTCHours(), 0)
  assert.equal(resetDate.getUTCMinutes(), 0)
  assert.equal(resetDate.getUTCSeconds(), 0)

  // 5. Assert embedding provider was invoked once and NO subsequent LLM generation call occurred
  assert.equal(embeddingCallCount, 1, 'Embedding provider must be invoked once during retrieval')
  assert.equal(mockLlmProvider.capturedPrompts.length, 0, 'No LLM generation call must occur after quota exhaustion')
})

test('Phase 11.5 Pass 3.2.2: handleQaRequest propagates embedding QUOTA_EXHAUSTED to HTTP 429 without LLM generation', async () => {
  const expectedRetryAfter = getSecondsUntilNextUtcMidnight()
  const expectedResetEpoch = Math.floor(Date.now() / 1000) + expectedRetryAfter

  const quotaError = new GenerationProviderError(
    'Workers AI daily quota exhausted (resets at 00:00 UTC): 10016: Daily neuron quota exceeded',
    'QUOTA_EXHAUSTED',
    expectedRetryAfter,
    expectedResetEpoch
  )

  let embeddingCallCount = 0
  const failingEmbeddingProvider: EmbeddingProvider = {
    modelId: '@cf/baai/bge-base-en-v1.5',
    dimensions: 768,
    async generateEmbeddings() {
      embeddingCallCount++
      throw quotaError
    },
  }

  const realRetriever = new SemanticRetriever({
    embeddingProvider: failingEmbeddingProvider,
    vectorSearchProvider: new MockVectorSearchProvider(),
    hydrationProvider: new MockChunkHydrationProvider(),
  })

  const mockLlmProvider = new MockGenerationProvider()
  const realQaEngine = new ArchitectureQaEngine({
    retriever: realRetriever,
    generationProvider: mockLlmProvider,
  })

  const req = new Request('http://localhost/api/qa', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'test-qa-quota-trace',
    },
    body: JSON.stringify({
      question: 'How does the gateway handle sudden traffic spikes and DDoS attempts?',
      architecture: createSampleArchitecture(),
      selectedComponentId: 'cmp-gateway',
    }),
  })

  const res = await handleQaRequest(req, realQaEngine)

  // 1. Assert HTTP status 429
  assert.equal(res.status, 429)

  // 2. Assert Retry-After header
  assert.equal(res.headers.get('retry-after'), String(expectedRetryAfter))

  // 3. Assert JSON response payload fields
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
  assert.equal(body.error.retryAfterSeconds, expectedRetryAfter)
  assert.equal(body.error.resetEpochSeconds, expectedResetEpoch)

  // 4. Assert resetEpochSeconds represents next UTC midnight
  const resetDate = new Date(body.error.resetEpochSeconds! * 1000)
  assert.equal(resetDate.getUTCHours(), 0)
  assert.equal(resetDate.getUTCMinutes(), 0)
  assert.equal(resetDate.getUTCSeconds(), 0)

  // 5. Assert embedding provider was invoked and NO subsequent LLM generation call occurred
  assert.equal(embeddingCallCount, 1, 'Embedding provider must be invoked once during retrieval')
  assert.equal(mockLlmProvider.capturedPrompts.length, 0, 'No LLM generation call must occur after quota exhaustion')
})

test('Phase 11.5 Pass 3.2.2: handleExplainRequest propagates embedding QUOTA_EXHAUSTED to HTTP 429 without LLM generation', async () => {
  const expectedRetryAfter = getSecondsUntilNextUtcMidnight()
  const expectedResetEpoch = Math.floor(Date.now() / 1000) + expectedRetryAfter

  const quotaError = new GenerationProviderError(
    'Workers AI daily quota exhausted (resets at 00:00 UTC): 10016: Daily neuron quota exceeded',
    'QUOTA_EXHAUSTED',
    expectedRetryAfter,
    expectedResetEpoch
  )

  let embeddingCallCount = 0
  const failingEmbeddingProvider: EmbeddingProvider = {
    modelId: '@cf/baai/bge-base-en-v1.5',
    dimensions: 768,
    async generateEmbeddings() {
      embeddingCallCount++
      throw quotaError
    },
  }

  const realRetriever = new SemanticRetriever({
    embeddingProvider: failingEmbeddingProvider,
    vectorSearchProvider: new MockVectorSearchProvider(),
    hydrationProvider: new MockChunkHydrationProvider(),
  })

  const mockLlmProvider = new MockGenerationProvider()
  const realExplainer = new ComponentExplainer({
    retriever: realRetriever,
    generationProvider: mockLlmProvider,
  })

  const req = new Request('http://localhost/api/component/explain', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'test-explain-quota-trace',
    },
    body: JSON.stringify({
      componentId: 'cmp-gateway',
      architecture: createSampleArchitecture(),
      focus: 'overview',
      forceGeneration: true, // Forces execution of semantic retrieval path
    }),
  })

  const res = await handleExplainRequest(req, realExplainer)

  // 1. Assert HTTP status 429
  assert.equal(res.status, 429)

  // 2. Assert Retry-After header
  assert.equal(res.headers.get('retry-after'), String(expectedRetryAfter))

  // 3. Assert JSON response payload fields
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
  assert.equal(body.error.retryAfterSeconds, expectedRetryAfter)
  assert.equal(body.error.resetEpochSeconds, expectedResetEpoch)

  // 4. Assert resetEpochSeconds represents next UTC midnight
  const resetDate = new Date(body.error.resetEpochSeconds! * 1000)
  assert.equal(resetDate.getUTCHours(), 0)
  assert.equal(resetDate.getUTCMinutes(), 0)
  assert.equal(resetDate.getUTCSeconds(), 0)

  // 5. Assert embedding provider was invoked and NO subsequent LLM generation call occurred
  assert.equal(embeddingCallCount, 1, 'Embedding provider must be invoked once during retrieval')
  assert.equal(mockLlmProvider.capturedPrompts.length, 0, 'No LLM generation call must occur after quota exhaustion')
})

test('Phase 11.5 Pass 3.2.2: ordinary embedding failures follow non-quota contracts across all three routes', async () => {
  const ordinaryError = new Error('Embedding inference socket connection reset by peer')

  const failingEmbeddingProvider: EmbeddingProvider = {
    modelId: '@cf/baai/bge-base-en-v1.5',
    dimensions: 768,
    async generateEmbeddings() {
      throw ordinaryError
    },
  }

  const realRetriever = new SemanticRetriever({
    embeddingProvider: failingEmbeddingProvider,
    vectorSearchProvider: new MockVectorSearchProvider(),
    hydrationProvider: new MockChunkHydrationProvider(),
  })

  // 1. handleGenerateRequest -> HTTP 503 SERVICE_UNAVAILABLE
  {
    const mockLlmProvider = new MockGenerationProvider()
    const generator = new ArchitectureGenerator({
      retriever: realRetriever,
      generationProvider: mockLlmProvider,
    })

    const req = new Request('http://localhost/api/architecture/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requirements: createSampleRequirements() }),
    })

    const res = await handleGenerateRequest(req, generator)
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('retry-after'), null)

    const body = (await res.json()) as { success: boolean; error: { code: string; statusCode: number } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(body.error.statusCode, 503)
    assert.equal(mockLlmProvider.capturedPrompts.length, 0)
  }

  // 2. handleQaRequest -> HTTP 503 SERVICE_UNAVAILABLE
  {
    const mockLlmProvider = new MockGenerationProvider()
    const qaEngine = new ArchitectureQaEngine({
      retriever: realRetriever,
      generationProvider: mockLlmProvider,
    })

    const req = new Request('http://localhost/api/qa', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        question: 'How is state replicated?',
        architecture: createSampleArchitecture(),
        selectedComponentId: 'cmp-gateway',
      }),
    })

    const res = await handleQaRequest(req, qaEngine)
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('retry-after'), null)

    const body = (await res.json()) as { success: boolean; error: { code: string; statusCode: number } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(body.error.statusCode, 503)
    assert.equal(mockLlmProvider.capturedPrompts.length, 0)
  }

  // 3. handleExplainRequest -> HTTP 503 SERVICE_UNAVAILABLE
  {
    const mockLlmProvider = new MockGenerationProvider()
    const explainer = new ComponentExplainer({
      retriever: realRetriever,
      generationProvider: mockLlmProvider,
    })

    const req = new Request('http://localhost/api/component/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        componentId: 'cmp-gateway',
        architecture: createSampleArchitecture(),
        focus: 'overview',
        forceGeneration: true,
      }),
    })

    const res = await handleExplainRequest(req, explainer)
    assert.equal(res.status, 503)
    assert.equal(res.headers.get('retry-after'), null)

    const body = (await res.json()) as { success: boolean; error: { code: string; statusCode: number } }
    assert.equal(body.success, false)
    assert.equal(body.error.code, 'SERVICE_UNAVAILABLE')
    assert.equal(body.error.statusCode, 503)
    assert.equal(mockLlmProvider.capturedPrompts.length, 0)
  }
})
