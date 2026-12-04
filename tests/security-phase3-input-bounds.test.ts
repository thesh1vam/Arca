/**
 * Arca Security Phase 3 — Strict Schema Input Bounds & Hardcoded Account ID Removal Tests
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { loadIngestionConfig } from '../ingestion/config.ts'
import { citationSchema } from '../validation/citation.ts'
import { qaMessageSchema } from '../validation/qa.ts'
import { requirementsSchema, scaleParametersSchema } from '../validation/requirements.ts'
import { customConnectionProtocolSchema } from '../validation/architecture.ts'
import {
  explainComponentRequestSchema,
  explainComponentResponseSchema,
  generateArchitectureOptionsSchema,
  qaRequestSchema,
  qaResponseSchema,
} from '../validation/contracts.ts'

function createValidRequirements() {
  return {
    id: 'req-1',
    systemName: 'Order Processing Platform',
    description: 'Event-driven order ingestion and payment settlement service.',
    functionalRequirements: [
      { id: 'fr-1', description: 'Accept checkout orders over HTTPS', priority: 'must-have' as const },
    ],
    nonFunctionalRequirements: [
      { id: 'nfr-1', category: 'latency' as const, description: 'p99 latency under 200ms' },
    ],
    constraints: [{ id: 'c-1', description: 'Deploy on Cloudflare Workers' }],
    assumptions: ['Traffic peaks during weekday business hours'],
    rawInput: 'Design a resilient order processing backend.',
    createdAt: 1_700_000_000_000,
  }
}

function createValidArchitecture() {
  return {
    id: 'arch-1',
    title: 'Order Processing Architecture',
    summary: 'API gateway backed by queue workers and transactional database.',
    assumptions: ['Single region active-active deployment'],
    requirements: createValidRequirements(),
    components: [
      {
        id: 'api-gateway',
        name: 'API Gateway',
        type: 'gateway' as const,
        description: 'Terminates TLS and routes authenticated API requests.',
        rationale: 'Centralizes rate limiting and request validation.',
        alternatives: [{ name: 'Reverse Proxy', rationale: 'Less built-in auth integration' }],
        tradeOffs: ['Additional network hop'],
        citationIds: ['cit-1'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
    citations: [
      {
        id: 'cit-1',
        sourceTitle: 'Designing Data-Intensive Applications',
        snippet: 'Event queues decouple ingestion spikes from downstream database writes.',
      },
    ],
    createdAt: 1_700_000_000_000,
  }
}

test('loadIngestionConfig never falls back to a hardcoded Cloudflare Account ID when CLOUDFLARE_ACCOUNT_ID is unset', () => {
  const prevAccountId = process.env.CLOUDFLARE_ACCOUNT_ID
  try {
    delete (process.env as Record<string, string | undefined>).CLOUDFLARE_ACCOUNT_ID
    const config = loadIngestionConfig({ dryRun: true })
    assert.equal(config.accountId, undefined)
    assert.notEqual(config.accountId, '4ac971b3753625c5d33dc597a81132e5')
  } finally {
    if (prevAccountId !== undefined) {
      ;(process.env as Record<string, string | undefined>).CLOUDFLARE_ACCOUNT_ID = prevAccountId
    }
  }
})

test('qaMessageSchema enforces explicit upper bounds while accepting valid messages', () => {
  const valid = qaMessageSchema.safeParse({
    id: 'msg-1',
    role: 'user',
    content: 'How does the API gateway handle burst traffic?',
    createdAt: 1_700_000_000_000,
    citationIds: ['cit-1'],
    referencedComponentIds: ['api-gateway'],
  })
  assert.equal(valid.success, true)

  assert.equal(
    qaMessageSchema.safeParse({
      id: 'm'.repeat(129),
      role: 'user',
      content: 'ok',
      createdAt: 1_700_000_000_000,
    }).success,
    false
  )
  assert.equal(
    qaMessageSchema.safeParse({
      id: 'msg-1',
      role: 'user',
      content: 'x'.repeat(8001),
      createdAt: 1_700_000_000_000,
    }).success,
    false
  )
  assert.equal(
    qaMessageSchema.safeParse({
      id: 'msg-1',
      role: 'user',
      content: 'ok',
      createdAt: -1,
    }).success,
    false
  )
  assert.equal(
    qaMessageSchema.safeParse({
      id: 'msg-1',
      role: 'user',
      content: 'ok',
      createdAt: 1_700_000_000_000,
      citationIds: Array.from({ length: 51 }, (_, i) => `cit-${i}`),
    }).success,
    false
  )
  assert.equal(
    qaMessageSchema.safeParse({
      id: 'msg-1',
      role: 'user',
      content: 'ok',
      createdAt: 1_700_000_000_000,
      referencedComponentIds: ['c'.repeat(129)],
    }).success,
    false
  )
})

test('citationSchema bounds snippet, titles, identifiers, relevanceScore, and metadata', () => {
  const valid = citationSchema.safeParse({
    id: 'cit-1',
    sourceTitle: 'Cloudflare Workers Architecture Guide',
    documentId: 'doc-1',
    chunkId: 'chunk-1',
    author: 'Systems Team',
    section: 'Edge Caching',
    snippet: 'Workers run isolates at edge locations close to end users.',
    relevanceScore: 0.92,
    metadata: { edition: 2, peerReviewed: true },
  })
  assert.equal(valid.success, true)

  assert.equal(
    citationSchema.safeParse({ id: 'c'.repeat(129), sourceTitle: 'Title', snippet: 'text' }).success,
    false
  )
  assert.equal(
    citationSchema.safeParse({ id: 'cit-1', sourceTitle: 't'.repeat(301), snippet: 'text' }).success,
    false
  )
  assert.equal(
    citationSchema.safeParse({ id: 'cit-1', sourceTitle: 'Title', snippet: 's'.repeat(4001) }).success,
    false
  )
  assert.equal(
    citationSchema.safeParse({ id: 'cit-1', sourceTitle: 'Title', snippet: 'text', relevanceScore: -0.1 }).success,
    false
  )
  assert.equal(
    citationSchema.safeParse({ id: 'cit-1', sourceTitle: 'Title', snippet: 'text', relevanceScore: 1001 }).success,
    false
  )
  const oversizedMetadata: Record<string, string> = {}
  for (let i = 0; i < 31; i++) {
    oversizedMetadata[`k${i}`] = 'v'
  }
  assert.equal(
    citationSchema.safeParse({
      id: 'cit-1',
      sourceTitle: 'Title',
      snippet: 'text',
      metadata: oversizedMetadata,
    }).success,
    false
  )
})

test('requirementsSchema and scaleParametersSchema reject oversized rawInput and negative or absurd scale values', () => {
  assert.equal(requirementsSchema.safeParse(createValidRequirements()).success, true)
  assert.equal(
    requirementsSchema.safeParse({ ...createValidRequirements(), rawInput: 'r'.repeat(10001) }).success,
    false
  )

  assert.equal(
    scaleParametersSchema.safeParse({
      dailyActiveUsers: 500_000,
      peakThroughput: '25,000 req/s',
      storageGrowth: '1 TB/month',
    }).success,
    true
  )
  assert.equal(scaleParametersSchema.safeParse({ dailyActiveUsers: -1 }).success, false)
  assert.equal(scaleParametersSchema.safeParse({ peakThroughput: -50 }).success, false)
  assert.equal(scaleParametersSchema.safeParse({ dailyActiveUsers: 100_000_000_000 }).success, false)
  assert.equal(scaleParametersSchema.safeParse({ peakThroughput: 10_000_000_000 }).success, false)
  assert.equal(scaleParametersSchema.safeParse({ storageGrowth: 'g'.repeat(101) }).success, false)
})

test('architecture and contract schemas bound protocol name, targetEnvironment, component IDs, and responses', () => {
  assert.equal(customConnectionProtocolSchema.safeParse({ kind: 'custom', name: 'nats-jetstream' }).success, true)
  assert.equal(
    customConnectionProtocolSchema.safeParse({ kind: 'custom', name: 'p'.repeat(129) }).success,
    false
  )

  assert.equal(
    generateArchitectureOptionsSchema.safeParse({ targetEnvironment: 'cloudflare-workers' }).success,
    true
  )
  assert.equal(
    generateArchitectureOptionsSchema.safeParse({ targetEnvironment: 'e'.repeat(257) }).success,
    false
  )

  const arch = createValidArchitecture()

  assert.equal(
    explainComponentRequestSchema.safeParse({ componentId: 'api-gateway', architecture: arch }).success,
    true
  )
  assert.equal(
    explainComponentRequestSchema.safeParse({ componentId: 'c'.repeat(129), architecture: arch }).success,
    false
  )

  assert.equal(
    explainComponentResponseSchema.safeParse({
      componentId: 'api-gateway',
      explanation: 'Handles edge ingress.',
      citations: [],
    }).success,
    true
  )
  assert.equal(
    explainComponentResponseSchema.safeParse({
      componentId: 'c'.repeat(129),
      explanation: 'Handles edge ingress.',
      citations: [],
    }).success,
    false
  )
  assert.equal(
    explainComponentResponseSchema.safeParse({
      componentId: 'api-gateway',
      explanation: 'e'.repeat(32001),
      citations: [],
    }).success,
    false
  )

  assert.equal(
    qaRequestSchema.safeParse({
      question: 'Where does caching happen?',
      architecture: arch,
      selectedComponentId: 'api-gateway',
    }).success,
    true
  )
  assert.equal(
    qaRequestSchema.safeParse({
      question: 'Where does caching happen?',
      architecture: arch,
      selectedComponentId: 'c'.repeat(129),
    }).success,
    false
  )

  assert.equal(
    qaResponseSchema.safeParse({
      answer: 'Caching happens at the edge CDN.',
      message: {
        id: 'msg-2',
        role: 'assistant',
        content: 'Caching happens at the edge CDN.',
        createdAt: 1_700_000_000_000,
      },
      citations: [],
    }).success,
    true
  )
  assert.equal(
    qaResponseSchema.safeParse({
      answer: 'a'.repeat(32001),
      message: {
        id: 'msg-2',
        role: 'assistant',
        content: 'Short',
        createdAt: 1_700_000_000_000,
      },
      citations: [],
    }).success,
    false
  )
})
