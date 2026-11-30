/**
 * Arca Architecture Generation Unit & Integration Tests (Phase 6)
 *
 * Validates the complete architecture generation pipeline using deterministic
 * mock retrieval and generation providers:
 * - Valid architecture generation with grounded citations
 * - Retrieval errors and empty retrieval handling
 * - Provider failures, timeouts, and malformed responses
 * - Defensive JSON parsing and schema violation rejections
 * - Duplicate component IDs, dangling connections, and self-connection integrity
 * - Ungrounded citation detection and authoritative citation resolution
 * - API route request validation and canonical error mapping
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Requirements } from '../domain/requirements.ts'
import {
  ArchitectureGenerator,
  ArchitectureGroundingError,
  ArchitectureIntegrityError,
  ArchitectureValidationError,
  buildArchitecturePrompt,
  buildRetrievalQueryFromRequirements,
  CloudflareWorkersAIGenerationProvider,
  extractResponseText,
  GenerationParsingError,
  GenerationProviderError,
  MockGenerationProvider,
  parseGenerationJson,
  verifyArchitectureIntegrity,
} from '../generation/index.ts'
import { MockEmbeddingProvider } from '../ingestion/embeddings.ts'
import {
  MockChunkHydrationProvider,
  MockVectorSearchProvider,
  SemanticRetriever,
  VectorSearchError,
} from '../retrieval/index.ts'
import { handleGenerateRequest } from '../app/api/architecture/generate/handler.ts'
import { POST } from '../app/api/architecture/generate/route.ts'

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

function setupMockRetriever() {
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  const hydrationProvider = new MockChunkHydrationProvider()

  // Register authentic knowledge chunk in mock retrieval
  hydrationProvider.registerChunk({
    chunkId: 'chk-dynamo-001',
    documentId: 'doc-amazon-dynamo',
    sourceId: 'src-amazon-dynamo-2007',
    sourceTitle: 'Amazon Dynamo (2007)',
    sectionTitle: 'Consistent Hashing and Partitioning',
    canonicalUrl: 'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf',
    publisher: 'Amazon.com, Inc.',
    sourceType: 'paper',
    content: 'Dynamo relies on consistent hashing to partition and replicate data across nodes.',
    contentHash: 'hash-dynamo-001',
    tokenCount: 15,
  })

  // Register vector in mock Vectorize index
  vectorSearchProvider.registerRecord(
    'chk-dynamo-001',
    new Array(768).fill(0.1),
    { sourceId: 'src-amazon-dynamo-2007', documentId: 'doc-amazon-dynamo' }
  )

  // Configure search to return chk-dynamo-001 with high similarity score >= 0.5 threshold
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

  return { retriever, vectorSearchProvider, hydrationProvider }
}

test('buildRetrievalQueryFromRequirements synthesizes bounded query text', () => {
  const reqs = createSampleRequirements()
  const query = buildRetrievalQueryFromRequirements(reqs)

  assert.ok(query.includes('High-Throughput Telemetry Platform'))
  assert.ok(query.includes('Ingests, partitions, and persists'))
  assert.ok(query.includes('Accept incoming telemetry'))
  assert.ok(query.length <= 1950)
})

test('buildArchitecturePrompt formats requirements, options, and retrieved evidence deterministically', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const retrievalResult = await retriever.retrieve('telemetry streaming')

  const prompt = buildArchitecturePrompt(reqs, retrievalResult, {
    targetEnvironment: 'cloudflare-workers',
    primaryOptimization: 'high-availability',
  })

  assert.ok(prompt.systemPrompt.includes("Arca's principal distributed systems architect"))
  assert.ok(prompt.userPrompt.includes('=== SYSTEM REQUIREMENTS ==='))
  assert.ok(prompt.userPrompt.includes('High-Throughput Telemetry Platform'))
  assert.ok(prompt.userPrompt.includes('Target Environment: cloudflare-workers'))
  assert.ok(prompt.userPrompt.includes('Primary Optimization Goal: high-availability'))
  assert.ok(prompt.userPrompt.includes('=== RETRIEVED KNOWLEDGE BASE EVIDENCE ==='))
  assert.ok(prompt.userPrompt.includes('chk-dynamo-001'))
})

test('parseGenerationJson extracts JSON object and strips markdown code fences', () => {
  // Plain JSON
  const plain = parseGenerationJson('{"title": "Test Arch"}')
  assert.equal(plain.title, 'Test Arch')

  // Wrapped in markdown codeblock
  const markdownWrapped = parseGenerationJson('```json\n{"title": "Markdown Arch"}\n```')
  assert.equal(markdownWrapped.title, 'Markdown Arch')

  // Conversational prefix and suffix
  const conversational = parseGenerationJson('Here is your architecture:\n{"title": "Padded Arch"}\nHope this helps!')
  assert.equal(conversational.title, 'Padded Arch')

  // Rejects empty text
  assert.throws(() => parseGenerationJson('   \n  '), GenerationParsingError)

  // Rejects invalid JSON
  assert.throws(() => parseGenerationJson('{ unclosed json'), GenerationParsingError)

  // Rejects JSON arrays
  assert.throws(() => parseGenerationJson('[{"not": "an object"}]'), GenerationParsingError)
})

test('ArchitectureGenerator executes end-to-end architecture generation with grounded citations', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  // Configure mock LLM to return valid architecture referencing the authentic retrieved chunk
  generationProvider.setMockResponse(
    JSON.stringify({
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
          citationIds: ['chk-dynamo-001'],
        },
        {
          id: 'cmp-queue',
          name: 'Partitioned Message Queue',
          type: 'queue',
          description: 'Buffers telemetry batches before persistence.',
          rationale: 'Absorbs spiky ingest workloads.',
          alternatives: [{ name: 'Synchronous write', rationale: 'Direct database bottleneck' }],
          tradeOffs: ['Eventual consistency lag'],
          citationIds: ['chk-dynamo-001'],
        },
      ],
      connections: [
        {
          id: 'conn-1',
          sourceComponentId: 'cmp-edge-gateway',
          targetComponentId: 'cmp-queue',
          protocol: 'https',
          description: 'Enqueues validated batches',
          isBidirectional: false,
          isAsync: true,
        },
      ],
      dataFlows: [
        {
          id: 'flow-1',
          name: 'Telemetry Ingest Flow',
          description: 'Ingests and buffers telemetry',
          type: 'write',
          componentIds: ['cmp-edge-gateway', 'cmp-queue'],
          steps: [
            {
              stepNumber: 1,
              componentId: 'cmp-edge-gateway',
              targetComponentId: 'cmp-queue',
              action: 'Enqueue payload batch',
            },
          ],
        },
      ],
      risks: [
        {
          id: 'risk-1',
          title: 'Buffer Overflow',
          category: 'bottleneck',
          severity: 'medium',
          description: 'Queue backlog can grow if downstream persistence slows down.',
          mitigation: 'Implement backpressure and dead-letter queues.',
          affectedComponentIds: ['cmp-queue'],
        },
      ],
    })
  )

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const response = await generator.generate({ requirements: reqs })

  assert.ok(response.architecture)
  assert.equal(response.architecture.id, 'arch-telemetry-1')
  assert.equal(response.architecture.components.length, 2)
  assert.equal(response.architecture.connections.length, 1)

  // Verify requirements preservation
  assert.equal(response.architecture.requirements.id, reqs.id)
  assert.equal(response.architecture.requirements.systemName, reqs.systemName)

  // Verify grounded citations
  assert.equal(response.citations.length, 1)
  const citation = response.citations[0]
  assert.ok(citation)
  assert.equal(citation.id, 'chk-dynamo-001')
  assert.equal(citation.sourceTitle, 'Amazon Dynamo (2007)')
  assert.equal(citation.author, 'Amazon.com, Inc.')
  assert.equal(
    citation.metadata?.canonicalUrl,
    'https://www.allthingsdistributed.com/files/amazon-dynamo-sosp2007.pdf'
  )
})

test('ArchitectureGenerator handles empty retrieval results gracefully with empty citations', async () => {
  const reqs = createSampleRequirements()
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider() // Empty index
  const hydrationProvider = new MockChunkHydrationProvider() // Empty D1

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const generationProvider = new MockGenerationProvider()
  generationProvider.setMockResponse(
    JSON.stringify({
      id: 'arch-empty-retrieval',
      title: 'Empty Retrieval Architecture',
      summary: 'Standard architecture when no literature matches.',
      assumptions: ['Operating under default assumptions without grounding citations'],
      components: [
        {
          id: 'cmp-1',
          name: 'Simple Service',
          type: 'service',
          description: 'Handles generic compute.',
          rationale: 'Standard service pattern.',
          alternatives: [],
          tradeOffs: [],
          citationIds: [],
        },
      ],
      connections: [],
      dataFlows: [],
      risks: [],
    })
  )

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const response = await generator.generate({ requirements: reqs })
  assert.equal(response.architecture.components.length, 1)
  assert.equal(response.citations.length, 0)
  assert.ok(
    response.architecture.assumptions.some((a) =>
      a.includes('No direct knowledge-base evidence was retrieved')
    )
  )
})

test('ArchitectureGenerator surfaces retrieval provider errors as SERVICE_UNAVAILABLE', async () => {
  const reqs = createSampleRequirements()
  const embeddingProvider = new MockEmbeddingProvider()
  const vectorSearchProvider = new MockVectorSearchProvider()
  // Force vector search provider to throw VectorSearchError
  vectorSearchProvider.search = async () => {
    throw new VectorSearchError('Vectorize index unavailable')
  }
  const hydrationProvider = new MockChunkHydrationProvider()

  const retriever = new SemanticRetriever({
    embeddingProvider,
    vectorSearchProvider,
    hydrationProvider,
  })

  const generationProvider = new MockGenerationProvider()
  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(async () => {
    await generator.generate({ requirements: reqs })
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationProviderError)
    assert.equal(err.code, 'SERVICE_UNAVAILABLE')
    assert.ok(err.message.includes('Vectorize index unavailable'))
    return true
  })
})

test('ArchitectureGenerator rejects ungrounded citation IDs not in retrieved evidence', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever() // Contains only 'chk-dynamo-001'
  const generationProvider = new MockGenerationProvider()

  // Model invents 'chk-hallucinated-999'
  generationProvider.setMockResponse(
    JSON.stringify({
      id: 'arch-hallucinated',
      title: 'Hallucinated Architecture',
      summary: 'Tries to cite non-existent evidence.',
      assumptions: [],
      components: [
        {
          id: 'cmp-1',
          name: 'Fake Component',
          type: 'service',
          description: 'Uses fabricated citation.',
          rationale: 'No justification.',
          alternatives: [],
          tradeOffs: [],
          citationIds: ['chk-hallucinated-999'], // UNGROUNDED!
        },
      ],
      connections: [],
      dataFlows: [],
      risks: [],
    })
  )

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(async () => {
    await generator.generate({ requirements: reqs })
  }, ArchitectureGroundingError)
})

test('verifyArchitectureIntegrity rejects duplicate component IDs', () => {
  const reqs = createSampleRequirements()
  const invalidArch = {
    id: 'arch-dup',
    title: 'Duplicate Arch',
    summary: 'Has duplicate component IDs.',
    assumptions: [],
    requirements: reqs,
    components: [
      {
        id: 'cmp-dup-1',
        name: 'Service A',
        type: 'service' as const,
        description: 'First service',
        rationale: '...',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
      {
        id: 'cmp-dup-1', // DUPLICATE!
        name: 'Service B',
        type: 'service' as const,
        description: 'Second service',
        rationale: '...',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
    citations: [],
  }

  assert.throws(() => {
    verifyArchitectureIntegrity(invalidArch, reqs, [])
  }, /Duplicate component ID "cmp-dup-1"/)
})

test('verifyArchitectureIntegrity rejects dangling connection references', () => {
  const reqs = createSampleRequirements()
  const invalidArch = {
    id: 'arch-dangling',
    title: 'Dangling Connection Arch',
    summary: 'References non-existent component.',
    assumptions: [],
    requirements: reqs,
    components: [
      {
        id: 'cmp-1',
        name: 'Service 1',
        type: 'service' as const,
        description: 'Valid service',
        rationale: '...',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-1',
        targetComponentId: 'cmp-ghost', // DANGLING!
        description: 'Points to ghost component',
      },
    ],
    dataFlows: [],
    risks: [],
    citations: [],
  }

  assert.throws(() => {
    verifyArchitectureIntegrity(invalidArch, reqs, [])
  }, ArchitectureIntegrityError)
})

test('verifyArchitectureIntegrity rejects self-connections', () => {
  const reqs = createSampleRequirements()
  const invalidArch = {
    id: 'arch-self-conn',
    title: 'Self Connection Arch',
    summary: 'Component loops back into itself.',
    assumptions: [],
    requirements: reqs,
    components: [
      {
        id: 'cmp-1',
        name: 'Service 1',
        type: 'service' as const,
        description: 'Self-loop service',
        rationale: '...',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-1',
        targetComponentId: 'cmp-1', // SELF-CONNECTION!
        description: 'Disallowed self-loop',
      },
    ],
    dataFlows: [],
    risks: [],
    citations: [],
  }

  assert.throws(
    () => {
      verifyArchitectureIntegrity(invalidArch, reqs, [])
    },
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureIntegrityError)
      assert.match(
        err.message,
        /Connection "conn-1" is a self-connection on component "cmp-1"\. Self-connections are disallowed\./
      )
      return true
    }
  )
})

test('ArchitectureGenerator successfully recovers after an initial self-connection (bounded 1 retry)', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  // Response 1: Contains invalid self-connection conn-node-to-node
  const initialWithSelfConn = JSON.stringify({
    id: 'arch-attempt-1',
    title: 'Initial Arch With Self Conn',
    summary: 'Initial synthesis',
    assumptions: [],
    components: [
      {
        id: 'cmp-gateway',
        name: 'Gateway',
        type: 'gateway',
        description: 'Edge gateway',
        rationale: 'Ingress',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
      {
        id: 'cmp-node',
        name: 'Node Service',
        type: 'service',
        description: 'Worker service',
        rationale: 'Compute',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-gw-to-node',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-node',
        protocol: 'https',
        description: 'Routes requests',
      },
      {
        id: 'conn-node-to-node',
        sourceComponentId: 'cmp-node',
        targetComponentId: 'cmp-node', // SELF-CONNECTION!
        protocol: 'tcp',
        description: 'Internal processing loop',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  // Response 2: Corrected architecture with distinct source and target components
  const correctedResponse = JSON.stringify({
    id: 'arch-attempt-2',
    title: 'Corrected Arch',
    summary: 'Corrected synthesis without self-connections',
    assumptions: [],
    components: [
      {
        id: 'cmp-gateway',
        name: 'Gateway',
        type: 'gateway',
        description: 'Edge gateway',
        rationale: 'Ingress',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
      {
        id: 'cmp-node',
        name: 'Node Service',
        type: 'service',
        description: 'Worker service with internal processing described here',
        rationale: 'Compute',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-gw-to-node',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-node',
        protocol: 'https',
        description: 'Routes requests',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  generationProvider.setMockResponses([initialWithSelfConn, correctedResponse])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const result = await generator.generate({ requirements: reqs })

  assert.ok(result.architecture)
  assert.equal(result.architecture.connections.length, 1)
  assert.equal(result.architecture.connections[0]?.id, 'conn-gw-to-node')
  assert.equal(result.architecture.connections[0]?.sourceComponentId, 'cmp-gateway')
  assert.equal(result.architecture.connections[0]?.targetComponentId, 'cmp-node')

  // Verify bounded regeneration: exactly 2 attempts
  assert.equal(generationProvider.capturedPrompts.length, 2)

  // Verify the second prompt contained corrective instructions identifying the invalid connection and violated constraint
  const secondPrompt = generationProvider.capturedPrompts[1]!
  assert.ok(secondPrompt.userPrompt.includes('CRITICAL REGENERATION DIRECTIVE: FIX INVALID SELF-CONNECTIONS'))
  assert.ok(secondPrompt.userPrompt.includes('conn-node-to-node'))
  assert.ok(secondPrompt.userPrompt.includes('cmp-node'))
  assert.ok(secondPrompt.userPrompt.includes('"sourceComponentId" !== "targetComponentId"'))
})

test('ArchitectureGenerator fails with ArchitectureIntegrityError when regenerated architecture still contains self-connection (no more than 1 retry)', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  const selfConnArch = JSON.stringify({
    id: 'arch-stubborn-self-conn',
    title: 'Stubborn Arch',
    summary: 'Never fixes self connection',
    assumptions: [],
    components: [
      {
        id: 'cmp-node',
        name: 'Node Service',
        type: 'service',
        description: 'Worker service',
        rationale: 'Compute',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-node-to-node',
        sourceComponentId: 'cmp-node',
        targetComponentId: 'cmp-node', // SELF-CONNECTION!
        protocol: 'tcp',
        description: 'Self-loop',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  // Return self-connection for both attempt 0 and attempt 1
  generationProvider.setMockResponses([selfConnArch, selfConnArch])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(
    async () => {
      await generator.generate({ requirements: reqs })
    },
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureIntegrityError)
      assert.match(
        err.message,
        /Connection "conn-node-to-node" is a self-connection on component "cmp-node"\. Self-connections are disallowed\./
      )
      return true
    }
  )

  // Strictly no more than 1 recovery attempt (total 2 attempts: attempt 0 + attempt 1)
  assert.equal(generationProvider.capturedPrompts.length, 2)
})

test('ArchitectureGenerator propagates provider error or timeout during recovery attempt', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  const initialWithSelfConn = JSON.stringify({
    id: 'arch-attempt-1',
    title: 'Initial Arch With Self Conn',
    summary: 'Initial synthesis',
    assumptions: [],
    components: [
      {
        id: 'cmp-node',
        name: 'Node',
        type: 'service',
        description: 'Compute',
        rationale: 'Compute',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-loop',
        sourceComponentId: 'cmp-node',
        targetComponentId: 'cmp-node',
        description: 'Loop',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  // First call returns initial with self conn; second call throws timeout
  generationProvider.setMockSequence([
    initialWithSelfConn,
    new GenerationProviderError('Workers AI request timed out', 'SERVICE_UNAVAILABLE'),
  ])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(
    async () => {
      await generator.generate({ requirements: reqs })
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationProviderError)
      assert.equal(err.code, 'SERVICE_UNAVAILABLE')
      assert.ok(err.message.includes('Workers AI request timed out'))
      return true
    }
  )

  assert.equal(generationProvider.capturedPrompts.length, 2)
})

test('ArchitectureGenerator processes valid architecture with distinct source and target in a single attempt without retrying', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  const validArch = JSON.stringify({
    id: 'arch-valid-single-attempt',
    title: 'Valid Single Attempt',
    summary: 'Valid architecture',
    assumptions: [],
    components: [
      {
        id: 'cmp-api',
        name: 'API Service',
        type: 'service',
        description: 'API layer',
        rationale: 'API',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
      {
        id: 'cmp-db',
        name: 'Database',
        type: 'database',
        description: 'Storage layer',
        rationale: 'Storage',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-api-to-db',
        sourceComponentId: 'cmp-api',
        targetComponentId: 'cmp-db',
        protocol: 'sql',
        description: 'SQL queries to database',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  generationProvider.setMockResponses([validArch])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const result = await generator.generate({ requirements: reqs })
  assert.ok(result.architecture)
  assert.equal(result.architecture.connections.length, 1)
  assert.equal(result.architecture.connections[0]?.sourceComponentId, 'cmp-api')
  assert.equal(result.architecture.connections[0]?.targetComponentId, 'cmp-db')
  assert.notEqual(
    result.architecture.connections[0]?.sourceComponentId,
    result.architecture.connections[0]?.targetComponentId
  )

  // Valid on first try: exactly 1 attempt
  assert.equal(generationProvider.capturedPrompts.length, 1)
})

test('ArchitectureGenerator rejects model outputs violating Zod schema constraints', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  // Missing required 'type' and 'description'
  generationProvider.setMockResponse(
    JSON.stringify({
      id: 'arch-invalid-schema',
      title: 'Invalid Schema Arch',
      summary: 'Missing required component fields.',
      assumptions: [],
      components: [
        {
          id: 'cmp-1',
          name: 'Broken Component',
          // type is missing!
        },
      ],
      connections: [],
      dataFlows: [],
      risks: [],
    })
  )

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(async () => {
    await generator.generate({ requirements: reqs })
  }, ArchitectureValidationError)
})

test('CloudflareWorkersAIGenerationProvider works with native binding and handles timeout', async () => {
  let capturedModel = ''
  const mockAiBinding = {
    async run(model: string, inputs: { messages: readonly { role: string; content: string }[] }) {
      capturedModel = model
      assert.ok(inputs.messages.length >= 2)
      return { response: '{"mock": "binding-response"}' }
    },
  }

  const provider = new CloudflareWorkersAIGenerationProvider({
    binding: mockAiBinding,
  })

  const text = await provider.generate({
    systemPrompt: 'System',
    userPrompt: 'User',
  })

  assert.equal(capturedModel, '@cf/meta/llama-3.3-70b-instruct-fp8-fast')
  assert.equal(text, '{"mock": "binding-response"}')

  // Test timeout handling
  const slowBinding = {
    async run() {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { response: 'late' }
    },
  }

  const timeoutProvider = new CloudflareWorkersAIGenerationProvider({
    binding: slowBinding,
    timeoutMs: 10,
  })

  await assert.rejects(async () => {
    await timeoutProvider.generate({ systemPrompt: 'Sys', userPrompt: 'Usr' })
  }, /timed out/)
})

test('POST /api/architecture/generate handles invalid JSON and schema validation failures', async () => {
  // 1. Malformed JSON request body
  const malformedReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{ invalid json',
  })
  const malformedRes = await POST(malformedReq)
  assert.equal(malformedRes.status, 400)
  const malformedData = (await malformedRes.json()) as { success: boolean; error: { code: string; message: string } }
  assert.equal(malformedData.success, false)
  assert.equal(malformedData.error.code, 'INVALID_INPUT')
  assert.ok(malformedData.error.message.includes('Malformed JSON'))

  // 2. Schema violation: missing required systemName
  const invalidPayloadReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requirements: {
        id: 'req-bad',
        // systemName missing!
        description: 'Missing system name',
        functionalRequirements: [],
        nonFunctionalRequirements: [],
        constraints: [],
        assumptions: [],
      },
    }),
  })
  const invalidRes = await POST(invalidPayloadReq)
  assert.equal(invalidRes.status, 400)
  const invalidData = (await invalidRes.json()) as { success: boolean; error: { code: string; details: unknown[] } }
  assert.equal(invalidData.success, false)
  assert.equal(invalidData.error.code, 'INVALID_INPUT')
  assert.ok(Array.isArray(invalidData.error.details))

  // 3. Unconfigured environment error (neither bindings nor credentials present)
  const validReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requirements: createSampleRequirements(),
    }),
  })

  const savedAccountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const savedToken = process.env.CLOUDFLARE_API_TOKEN
  delete process.env.CLOUDFLARE_ACCOUNT_ID
  delete process.env.CLOUDFLARE_API_TOKEN

  try {
    const unconfiguredRes = await POST(validReq)
    assert.equal(unconfiguredRes.status, 503)
    const unconfiguredData = (await unconfiguredRes.json()) as { success: boolean; error: { code: string } }
    assert.equal(unconfiguredData.success, false)
    assert.equal(unconfiguredData.error.code, 'SERVICE_UNAVAILABLE')
  } finally {
    if (savedAccountId) process.env.CLOUDFLARE_ACCOUNT_ID = savedAccountId
    if (savedToken) process.env.CLOUDFLARE_API_TOKEN = savedToken
  }

})

test('POST /api/architecture/generate: declared Content-Length above 100 KB returns HTTP 413', async () => {
  const oversizedReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '150000',
    },
    body: JSON.stringify({
      requirements: createSampleRequirements(),
    }),
  })
  const oversizedRes = await POST(oversizedReq)
  assert.equal(oversizedRes.status, 413)
  const oversizedData = (await oversizedRes.json()) as { success: boolean; error: { code: string; message: string } }
  assert.equal(oversizedData.success, false)
  assert.ok(oversizedData.error.message.includes('maximum allowed size'))
})

test('POST /api/architecture/generate: inaccurate Content-Length under limit with oversized stream returns HTTP 413', async () => {
  let streamCancelled = false
  const inaccurateStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(25_000).fill(120))
    },
    cancel() {
      streamCancelled = true
    },
  })
  const inaccurateReq = new Request('http://localhost:3000/api/architecture/generate', {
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
  assert.equal(streamCancelled, true, 'Stream reader must be cancelled when stream exceeds limit')
  const inaccurateData = (await inaccurateRes.json()) as any
  assert.equal(inaccurateData.error.code, 'INVALID_INPUT')
  assert.equal(inaccurateData.error.statusCode, 413)
})

test('POST /api/architecture/generate: malformed Content-Length header returns HTTP 400', async () => {
  const badLengthReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '-999',
    },
    body: JSON.stringify({ requirements: createSampleRequirements() }),
  })
  const badLengthRes = await POST(badLengthReq)
  assert.equal(badLengthRes.status, 400)
  const badLengthData = (await badLengthRes.json()) as any
  assert.equal(badLengthData.error.code, 'INVALID_INPUT')
  assert.equal(badLengthData.error.statusCode, 400)
  assert.ok(badLengthData.error.message.includes('Malformed Content-Length'))
})

test('POST /api/architecture/generate: oversized request never invokes downstream generator', async () => {
  let generatorInvoked = false
  const generatorSpy = {
    async generate() {
      generatorInvoked = true
      throw new Error('Downstream generator.generate must NOT be called on oversized requests')
    },
  } as unknown as ArchitectureGenerator

  const spyOversizedReq = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': '150000',
    },
    body: JSON.stringify({ requirements: createSampleRequirements() }),
  })
  const spyOversizedRes = await handleGenerateRequest(spyOversizedReq, generatorSpy)
  assert.equal(spyOversizedRes.status, 413)
  assert.equal(generatorInvoked, false, 'Downstream generator.generate was invoked despite payload being oversized')
})

test('POST /api/architecture/generate maps server-side model errors to HTTP 500 INTERNAL_ERROR (NOT 400)', async () => {
  const reqs = createSampleRequirements()

  // 1. GenerationParsingError (model emits malformed JSON)
  const parsingFailingGenerator = {
    async generate() {
      throw new GenerationParsingError('Unexpected token in JSON at position 12', '{"bad')
    },
  } as unknown as ArchitectureGenerator

  const req1 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res1 = await handleGenerateRequest(req1, parsingFailingGenerator)
  assert.equal(res1.status, 500)
  const data1 = (await res1.json()) as any
  assert.equal(data1.success, false)
  assert.equal(data1.error.code, 'INTERNAL_ERROR')
  assert.equal(data1.error.statusCode, 500)
  assert.ok(data1.error.message.includes('Generation model output error'))

  // 2. ArchitectureValidationError on model output (stage === 'output')
  const schemaFailingGenerator = {
    async generate() {
      throw new ArchitectureValidationError('Generated architecture violated canonical schema constraints.', undefined, 'output')
    },
  } as unknown as ArchitectureGenerator

  const req2 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res2 = await handleGenerateRequest(req2, schemaFailingGenerator)
  assert.equal(res2.status, 500)
  const data2 = (await res2.json()) as any
  assert.equal(data2.success, false)
  assert.equal(data2.error.code, 'INTERNAL_ERROR')
  assert.equal(data2.error.statusCode, 500)

  // 3. ArchitectureIntegrityError (integrity violation)
  const integrityFailingGenerator = {
    async generate() {
      throw new ArchitectureIntegrityError('Duplicate component ID "cmp-1"')
    },
  } as unknown as ArchitectureGenerator

  const req3 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res3 = await handleGenerateRequest(req3, integrityFailingGenerator)
  assert.equal(res3.status, 500)
  const data3 = (await res3.json()) as any
  assert.equal(data3.success, false)
  assert.equal(data3.error.code, 'INTERNAL_ERROR')
  assert.equal(data3.error.statusCode, 500)

  // 4. ArchitectureGroundingError (hallucinated citation)
  const groundingFailingGenerator = {
    async generate() {
      throw new ArchitectureGroundingError('Cited non-existent chunk ID "chk-ghost"')
    },
  } as unknown as ArchitectureGenerator

  const req4 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res4 = await handleGenerateRequest(req4, groundingFailingGenerator)
  assert.equal(res4.status, 500)
  const data4 = (await res4.json()) as any
  assert.equal(data4.success, false)
  assert.equal(data4.error.code, 'INTERNAL_ERROR')
  assert.equal(data4.error.statusCode, 500)
})

test('POST /api/architecture/generate maps RATE_LIMITED to HTTP 429 and SERVICE_UNAVAILABLE to HTTP 503', async () => {
  const reqs = createSampleRequirements()

  // 1. RATE_LIMITED -> 429
  const rateLimitedGenerator = {
    async generate() {
      throw new GenerationProviderError('Rate limit exceeded: 429', 'RATE_LIMITED')
    },
  } as unknown as ArchitectureGenerator

  const req1 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res1 = await handleGenerateRequest(req1, rateLimitedGenerator)
  assert.equal(res1.status, 429)
  const data1 = (await res1.json()) as any
  assert.equal(data1.success, false)
  assert.equal(data1.error.code, 'RATE_LIMITED')
  assert.equal(data1.error.statusCode, 429)

  // 2. SERVICE_UNAVAILABLE -> 503
  const unavailableGenerator = {
    async generate() {
      throw new GenerationProviderError('Service temporarily unavailable: 503', 'SERVICE_UNAVAILABLE')
    },
  } as unknown as ArchitectureGenerator

  const req2 = new Request('http://localhost:3000/api/architecture/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requirements: reqs }),
  })
  const res2 = await handleGenerateRequest(req2, unavailableGenerator)
  assert.equal(res2.status, 503)
  const data2 = (await res2.json()) as any
  assert.equal(data2.success, false)
  assert.equal(data2.error.code, 'SERVICE_UNAVAILABLE')
  assert.equal(data2.error.statusCode, 503)
})

test('verifyArchitectureIntegrity rejects ungrounded sourceChunkIds on components', () => {
  const reqs = createSampleRequirements()
  const architecture = {
    id: 'arch-ungrounded-chunk',
    title: 'Ungrounded Chunk Arch',
    summary: 'Summary',
    assumptions: [],
    requirements: reqs,
    components: [
      {
        id: 'cmp-1',
        name: 'Component 1',
        type: 'service' as const,
        description: 'Description',
        rationale: 'Rationale',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
        sourceChunkIds: ['invented-chunk-xyz'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
    citations: [],
  }

  assert.throws(() => {
    verifyArchitectureIntegrity(architecture, reqs, [])
  }, (err: unknown) => {
    assert.ok(err instanceof ArchitectureGroundingError)
    assert.ok(err.message.includes('invented-chunk-xyz'))
    return true
  })
})

test('parseGenerationJson rejects oversized and unexpected output formats', () => {
  // 1. Non-string input
  assert.throws(() => {
    // @ts-expect-error test invalid type
    parseGenerationJson(12345)
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationParsingError)
    assert.ok(err.message.includes('non-string'))
    return true
  })

  // 2. Oversized input (>100,000 characters)
  const hugeText = '{"a": "' + 'x'.repeat(105_000) + '"}'
  assert.throws(() => {
    parseGenerationJson(hugeText)
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationParsingError)
    assert.ok(err.message.includes('maximum allowed size'))
    return true
  })

  // 3. Array output preceded by explanatory text
  const arrayWithPrefix = 'Here are the components:\n[{"id": "cmp-1"}]'
  assert.throws(() => {
    parseGenerationJson(arrayWithPrefix)
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationParsingError)
    assert.ok(err.message.includes('must be a JSON object, but received an array'))
    return true
  })
})

test('CloudflareWorkersAIGenerationProvider rejects unexpected object response structures', async () => {
  const weirdBinding = {
    async run() {
      // Returns object without response string
      return { unexpectedField: 12345 }
    },
  }

  const provider = new CloudflareWorkersAIGenerationProvider({
    binding: weirdBinding,
  })

  await assert.rejects(async () => {
    await provider.generate({ systemPrompt: 'Sys', userPrompt: 'Usr' })
  }, (err: unknown) => {
    assert.ok(err instanceof GenerationProviderError)
    assert.equal(err.code, 'INTERNAL_ERROR')
    assert.ok(err.message.includes('unexpected response structure'))
    return true
  })
})

test('CloudflareWorkersAIGenerationProvider extracts text from OpenAI/chat-completions choices format', async () => {
  const choicesBinding = {
    async run() {
      return {
        id: 'chatcmpl-123',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: '{"status": "ok"}' },
          },
        ],
      }
    },
  }

  const provider = new CloudflareWorkersAIGenerationProvider({
    binding: choicesBinding,
  })

  const output = await provider.generate({ systemPrompt: 'Sys', userPrompt: 'Usr' })
  assert.equal(output, '{"status": "ok"}')
})

test('CloudflareWorkersAIGenerationProvider extracts text from nested result.choices format', async () => {
  const nestedChoicesBinding = {
    async run() {
      return {
        result: {
          choices: [
            {
              message: { content: '{"nested": "success"}' },
            },
          ],
        },
      }
    },
  }

  const provider = new CloudflareWorkersAIGenerationProvider({
    binding: nestedChoicesBinding,
  })

  const output = await provider.generate({ systemPrompt: 'Sys', userPrompt: 'Usr' })
  assert.equal(output, '{"nested": "success"}')
})

test('extractResponseText serializes non-null plain object response to JSON string', () => {
  const result1 = extractResponseText({ response: { id: 'arch-1' } })
  assert.equal(result1, JSON.stringify({ id: 'arch-1' }))

  const result2 = extractResponseText({ result: { response: { system: 'distributed' } } })
  assert.equal(result2, JSON.stringify({ system: 'distributed' }))

  const result3 = extractResponseText({
    choices: [{ message: { content: { key: 'value' } } }],
  })
  assert.equal(result3, JSON.stringify({ key: 'value' }))
})

test('ArchitectureGenerator retries and recovers on attempt 1 when attempt 0 emits invalid JSON (GenerationParsingError)', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  const invalidJson = 'Not valid JSON at all { unclosed'
  const validArchJson = JSON.stringify({
    id: 'arch-recovered-1',
    title: 'Recovered Architecture',
    summary: 'Successfully recovered from parsing failure',
    assumptions: [],
    components: [
      {
        id: 'cmp-gw',
        name: 'Gateway',
        type: 'gateway',
        description: 'Edge API gateway',
        rationale: 'Ingress routing',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
      {
        id: 'cmp-svc',
        name: 'Service',
        type: 'service',
        description: 'Business service',
        rationale: 'Processing',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [
      {
        id: 'conn-gw-svc',
        sourceComponentId: 'cmp-gw',
        targetComponentId: 'cmp-svc',
        protocol: 'https',
        description: 'Dispatches calls',
      },
    ],
    dataFlows: [],
    risks: [],
  })

  generationProvider.setMockResponses([invalidJson, validArchJson])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const usages: unknown[] = []
  const result = await generator.generate(
    { requirements: reqs },
    { onUsage: (u) => usages.push(u) }
  )

  assert.ok(result.architecture)
  assert.equal(result.architecture.id, 'arch-recovered-1')
  assert.equal(generationProvider.capturedPrompts.length, 2)

  // Verify the second prompt contained corrective directives for parsing error
  const secondPrompt = generationProvider.capturedPrompts[1]!
  assert.ok(secondPrompt.userPrompt.includes('CRITICAL REGENERATION DIRECTIVE: FIX PREVIOUS ERRORS'))
  assert.ok(secondPrompt.userPrompt.includes('OUTPUT FORMAT: Output ONLY valid, raw JSON'))
})

test('ArchitectureGenerator retries and recovers on attempt 1 when attempt 0 emits ungrounded citation ID (ArchitectureGroundingError)', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  const ungroundedArchJson = JSON.stringify({
    id: 'arch-ungrounded-1',
    title: 'Ungrounded Architecture',
    summary: 'Cites nonexistent citation chunk',
    assumptions: [],
    components: [
      {
        id: 'cmp-gw',
        name: 'Gateway',
        type: 'gateway',
        description: 'Edge API gateway',
        rationale: 'Ingress routing',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chunk-invented-phantom'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
  })

  const validGroundedArchJson = JSON.stringify({
    id: 'arch-grounded-1',
    title: 'Grounded Architecture',
    summary: 'Cites valid authentic chunk',
    assumptions: [],
    components: [
      {
        id: 'cmp-gw',
        name: 'Gateway',
        type: 'gateway',
        description: 'Edge API gateway',
        rationale: 'Ingress routing',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chk-dynamo-001'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
  })

  generationProvider.setMockResponses([ungroundedArchJson, validGroundedArchJson])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  const result = await generator.generate({ requirements: reqs })

  assert.ok(result.architecture)
  assert.equal(result.architecture.id, 'arch-grounded-1')
  assert.equal(generationProvider.capturedPrompts.length, 2)

  const secondPrompt = generationProvider.capturedPrompts[1]!
  assert.ok(secondPrompt.userPrompt.includes('CRITICAL REGENERATION DIRECTIVE: FIX PREVIOUS ERRORS'))
  assert.ok(secondPrompt.userPrompt.includes('chunk-invented-phantom'))
  assert.ok(secondPrompt.userPrompt.includes('CITATION GROUNDING: Reference ONLY valid citation/chunk IDs'))
})

test('ArchitectureGenerator fails closed and rethrows canonical error when attempt 1 still fails', async () => {
  const reqs = createSampleRequirements()
  const { retriever } = setupMockRetriever()
  const generationProvider = new MockGenerationProvider()

  // Case A: Both attempts fail JSON parsing -> rethrows GenerationParsingError
  generationProvider.setMockResponses(['broken json 1', 'broken json 2'])

  const generator = new ArchitectureGenerator({
    retriever,
    generationProvider,
  })

  await assert.rejects(
    async () => {
      await generator.generate({ requirements: reqs })
    },
    (err: unknown) => {
      assert.ok(err instanceof GenerationParsingError)
      return true
    }
  )
  assert.equal(generationProvider.capturedPrompts.length, 2, 'Must bound inference to exactly 2 attempts')

  // Case B: Both attempts emit ungrounded citation IDs -> rethrows ArchitectureGroundingError
  const ungrounded1 = JSON.stringify({
    id: 'arch-ungrounded-a',
    title: 'Ungrounded A',
    summary: 'Cites bad chunk',
    assumptions: [],
    components: [
      {
        id: 'cmp-1',
        name: 'Service',
        type: 'service',
        description: 'Desc',
        rationale: 'Rat',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chunk-bad-1'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
  })
  const ungrounded2 = JSON.stringify({
    id: 'arch-ungrounded-b',
    title: 'Ungrounded B',
    summary: 'Still cites bad chunk',
    assumptions: [],
    components: [
      {
        id: 'cmp-1',
        name: 'Service',
        type: 'service',
        description: 'Desc',
        rationale: 'Rat',
        alternatives: [],
        tradeOffs: [],
        citationIds: ['chunk-bad-2'],
      },
    ],
    connections: [],
    dataFlows: [],
    risks: [],
  })

  const generationProviderB = new MockGenerationProvider()
  generationProviderB.setMockResponses([ungrounded1, ungrounded2])

  const generatorB = new ArchitectureGenerator({
    retriever,
    generationProvider: generationProviderB,
  })

  await assert.rejects(
    async () => {
      await generatorB.generate({ requirements: reqs })
    },
    (err: unknown) => {
      assert.ok(err instanceof ArchitectureGroundingError)
      assert.ok(err.message.includes('chunk-bad-2'))
      return true
    }
  )
  assert.equal(generationProviderB.capturedPrompts.length, 2, 'Must bound inference to exactly 2 attempts')
})

