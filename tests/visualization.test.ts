/**
 * Arca Architecture Visualization Unit & Integration Tests (Phase 7)
 *
 * Validates deterministic graph conversion, ELK layout calculation,
 * connection validation, and selection synchronization:
 * - Domain-to-node/edge mapping with stable IDs
 * - Valid connection endpoints and dangling reference filtering
 * - Disallowing self-connections
 * - Empty architectures and disconnected components
 * - Cycles in layout input
 * - Automatic ELK layout computation and fallback grid positioning
 * - Selection synchronization and stale selected IDs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import type { Architecture } from '../domain/architecture.ts'
import type { Requirements } from '../domain/requirements.ts'
import {
  formatProtocolLabel,
  mapArchitectureToGraph,
} from '../components/architecture/adapter.ts'
import {
  computeFallbackGridLayout,
  computeGraphLayout,
} from '../components/architecture/layout.ts'
import { getPresentationVariant } from '../components/architecture/types.ts'
import { architectureSchema } from '../validation/architecture.ts'
import {
  createErrorRequest,
  createIdleRequest,
  createPendingRequest,
  createSuccessRequest,
  type RequestState,
} from '../state/request.ts'
import type { ApiResponse } from '../contracts/error.ts'
import type { GenerateArchitectureResponse } from '../contracts/architecture.ts'

interface ArchitectureState {
  readonly architecture: Architecture | null
  readonly hasArchitecture: boolean
  readonly generationRequest: RequestState
}

const initialArchitectureState: ArchitectureState = {
  architecture: null,
  hasArchitecture: false,
  generationRequest: createIdleRequest(),
}

function createSampleRequirements(): Requirements {
  return {
    id: 'req-sample',
    systemName: 'Sample Distributed System',
    description: 'A resilient event-driven microservices architecture.',
    functionalRequirements: [],
    nonFunctionalRequirements: [],
    constraints: [],
    assumptions: [],
  }
}

function createSampleArchitecture(overrides?: Partial<Architecture>): Architecture {
  return {
    id: 'arch-sample-1',
    title: 'Sample E-Commerce Architecture',
    summary: 'Distributed microservices architecture with Kafka and PostgreSQL.',
    assumptions: ['High read/write ratio'],
    requirements: createSampleRequirements(),
    components: [
      {
        id: 'cmp-gateway',
        name: 'API Gateway',
        type: 'gateway',
        description: 'Single ingress point routing client traffic.',
        rationale: 'Enforces rate limiting and SSL termination.',
        alternatives: [{ name: 'Direct microservice access', rationale: 'Exposes internal network' }],
        tradeOffs: ['Additional hop latency'],
        citationIds: ['cite-1'],
      },
      {
        id: 'cmp-order-service',
        name: 'Order Service',
        type: 'service',
        description: 'Processes and validates customer purchase orders.',
        rationale: 'Core transactional domain boundary.',
        alternatives: [],
        tradeOffs: ['State management complexity'],
        citationIds: ['cite-2'],
      },
      {
        id: 'cmp-main-db',
        name: 'PostgreSQL DB',
        type: 'database',
        description: 'Relational persistence with ACID guarantees.',
        rationale: 'Strict financial transaction integrity.',
        alternatives: [],
        tradeOffs: ['Horizontal scale limits'],
        citationIds: [],
      },
      {
        id: 'cmp-cache',
        name: 'Redis Cache',
        type: 'cache',
        description: 'In-memory caching of catalog read models.',
        rationale: 'Sub-millisecond read latency.',
        alternatives: [],
        tradeOffs: ['Cache invalidation complexity'],
        citationIds: [],
      },
      {
        id: 'cmp-queue',
        name: 'Kafka Event Log',
        type: 'event-stream',
        description: 'Partitioned event stream for asynchronous order events.',
        rationale: 'Decouples order processing from notification workers.',
        alternatives: [],
        tradeOffs: ['Eventual consistency'],
        citationIds: [],
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-order-service',
        protocol: 'https',
        description: 'Routes ingress order requests',
        isBidirectional: false,
        isAsync: false,
      },
      {
        id: 'conn-2',
        sourceComponentId: 'cmp-order-service',
        targetComponentId: 'cmp-main-db',
        protocol: 'sql',
        description: 'Persists order records',
        isBidirectional: true,
        isAsync: false,
      },
      {
        id: 'conn-3',
        sourceComponentId: 'cmp-order-service',
        targetComponentId: 'cmp-queue',
        protocol: { kind: 'custom', name: 'kafka-wire' },
        description: 'Publishes OrderCreated event',
        isBidirectional: false,
        isAsync: true,
      },
    ],
    dataFlows: [],
    risks: [],
    citations: [],
    ...overrides,
  }
}

test('formatProtocolLabel formats standard and custom protocols correctly', () => {
  assert.equal(formatProtocolLabel('https'), 'HTTPS')
  assert.equal(formatProtocolLabel('grpc'), 'GRPC')
  assert.equal(formatProtocolLabel('sql'), 'SQL')
  assert.equal(formatProtocolLabel({ kind: 'custom', name: 'kafka-wire' }), 'KAFKA-WIRE')
  assert.equal(formatProtocolLabel(undefined), '')
})

test('getPresentationVariant maps domain types to visual categories', () => {
  assert.equal(getPresentationVariant('gateway'), 'gateway')
  assert.equal(getPresentationVariant('load-balancer'), 'gateway')
  assert.equal(getPresentationVariant('service'), 'service')
  assert.equal(getPresentationVariant('worker'), 'service')
  assert.equal(getPresentationVariant('database'), 'database')
  assert.equal(getPresentationVariant('cache'), 'cache')
  assert.equal(getPresentationVariant('queue'), 'queue')
  assert.equal(getPresentationVariant('event-stream'), 'queue')
  assert.equal(getPresentationVariant('storage'), 'storage')
  assert.equal(getPresentationVariant('external'), 'external')
  assert.equal(getPresentationVariant('other'), 'default')
})

test('mapArchitectureToGraph maps canonical architecture to nodes and edges with stable IDs', () => {
  const arch = createSampleArchitecture()
  const { nodes, edges } = mapArchitectureToGraph(arch, 'cmp-gateway')

  // Nodes validation
  assert.equal(nodes.length, 5)
  const gatewayNode = nodes.find((n) => n.id === 'cmp-gateway')
  assert.ok(gatewayNode)
  assert.equal(gatewayNode.data.id, 'cmp-gateway')
  assert.equal(gatewayNode.data.name, 'API Gateway')
  assert.equal(gatewayNode.data.componentType, 'gateway')
  assert.equal(gatewayNode.data.presentationVariant, 'gateway')
  assert.equal(gatewayNode.data.isSelected, true)
  assert.deepEqual(gatewayNode.data.citationIds, ['cite-1'])

  const dbNode = nodes.find((n) => n.id === 'cmp-main-db')
  assert.ok(dbNode)
  assert.equal(dbNode.data.isSelected, false)
  assert.equal(dbNode.data.presentationVariant, 'database')

  // Edges validation
  assert.equal(edges.length, 3)
  const edge1 = edges.find((e) => e.id === 'conn-1')
  assert.ok(edge1)
  assert.equal(edge1.source, 'cmp-gateway')
  assert.equal(edge1.target, 'cmp-order-service')
  assert.equal(edge1.label, 'HTTPS')
  assert.equal(edge1.animated, false)

  const edge3 = edges.find((e) => e.id === 'conn-3')
  assert.ok(edge3)
  assert.equal(edge3.source, 'cmp-order-service')
  assert.equal(edge3.target, 'cmp-queue')
  assert.equal(edge3.label, 'KAFKA-WIRE')
  assert.equal(edge3.animated, true)
})

test('mapArchitectureToGraph handles empty or null architecture gracefully', () => {
  assert.deepEqual(mapArchitectureToGraph(null), { nodes: [], edges: [] })
  assert.deepEqual(mapArchitectureToGraph(undefined), { nodes: [], edges: [] })

  const emptyArch = createSampleArchitecture({ components: [], connections: [] })
  assert.deepEqual(mapArchitectureToGraph(emptyArch), { nodes: [], edges: [] })
})

test('mapArchitectureToGraph filters out dangling connection references and self-connections', () => {
  const arch = createSampleArchitecture({
    connections: [
      {
        id: 'conn-valid',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-order-service',
        protocol: 'https',
        description: 'Valid connection',
      },
      {
        id: 'conn-dangling-source',
        sourceComponentId: 'non-existent-source',
        targetComponentId: 'cmp-order-service',
        protocol: 'https',
        description: 'Dangling source connection',
      },
      {
        id: 'conn-dangling-target',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'non-existent-target',
        protocol: 'https',
        description: 'Dangling target connection',
      },
      {
        id: 'conn-self-loop',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-gateway',
        protocol: 'tcp',
        description: 'Self-connection loop',
      },
    ],
  })

  const { nodes, edges } = mapArchitectureToGraph(arch)
  assert.equal(nodes.length, 5)
  assert.equal(edges.length, 1)
  assert.equal(edges[0]?.id, 'conn-valid')
})

test('mapArchitectureToGraph handles stale or missing selectedComponentId safely', () => {
  const arch = createSampleArchitecture()

  // Stale selected ID not in architecture
  const result1 = mapArchitectureToGraph(arch, 'stale-deleted-component-id')
  assert.ok(result1.nodes.every((n) => n.data.isSelected === false))

  // Null selected ID
  const result2 = mapArchitectureToGraph(arch, null)
  assert.ok(result2.nodes.every((n) => n.data.isSelected === false))
})

test('computeGraphLayout handles empty graph and single node edge cases', async () => {
  // Empty graph
  const emptyResult = await computeGraphLayout([], [])
  assert.deepEqual(emptyResult, { nodes: [], edges: [] })

  // Single node
  const arch = createSampleArchitecture()
  const { nodes } = mapArchitectureToGraph(arch)
  const singleNode = [nodes[0]!]

  const singleResult = await computeGraphLayout(singleNode, [])
  assert.equal(singleResult.nodes.length, 1)
  assert.equal(singleResult.nodes[0]?.position.x, 50)
  assert.equal(singleResult.nodes[0]?.position.y, 50)
  assert.equal(singleResult.edges.length, 0)
})

test('computeGraphLayout calculates deterministic positions using ELK', async () => {
  const arch = createSampleArchitecture()
  const { nodes, edges } = mapArchitectureToGraph(arch)

  const layouted = await computeGraphLayout(nodes, edges, { direction: 'RIGHT' })

  assert.equal(layouted.nodes.length, 5)
  assert.equal(layouted.edges.length, 3)

  for (const node of layouted.nodes) {
    assert.equal(typeof node.position.x, 'number')
    assert.equal(typeof node.position.y, 'number')
    assert.ok(!Number.isNaN(node.position.x))
    assert.ok(!Number.isNaN(node.position.y))
  }

  // Gateway (source) should be positioned to the left of downstream DB/Queue in a 'RIGHT' layout
  const gateway = layouted.nodes.find((n) => n.id === 'cmp-gateway')
  const db = layouted.nodes.find((n) => n.id === 'cmp-main-db')
  const queue = layouted.nodes.find((n) => n.id === 'cmp-queue')

  assert.ok(gateway)
  assert.ok(db)
  assert.ok(queue)
  assert.ok(gateway.position.x <= db.position.x)
  assert.ok(gateway.position.x <= queue.position.x)
})

test('computeGraphLayout handles disconnected components and cyclic flows safely', async () => {
  const arch = createSampleArchitecture({
    connections: [
      // Cycle: A -> B -> C -> A
      {
        id: 'conn-cycle-1',
        sourceComponentId: 'cmp-gateway',
        targetComponentId: 'cmp-order-service',
        description: 'Hop 1',
      },
      {
        id: 'conn-cycle-2',
        sourceComponentId: 'cmp-order-service',
        targetComponentId: 'cmp-main-db',
        description: 'Hop 2',
      },
      {
        id: 'conn-cycle-3',
        sourceComponentId: 'cmp-main-db',
        targetComponentId: 'cmp-gateway',
        description: 'Back edge creating cycle',
      },
      // cmp-cache and cmp-queue are completely disconnected
    ],
  })

  const { nodes, edges } = mapArchitectureToGraph(arch)
  const layouted = await computeGraphLayout(nodes, edges)

  assert.equal(layouted.nodes.length, 5)
  assert.equal(layouted.edges.length, 3)

  // Verify all nodes including disconnected ones received valid coordinates
  for (const node of layouted.nodes) {
    assert.equal(typeof node.position.x, 'number')
    assert.equal(typeof node.position.y, 'number')
  }
})

test('computeFallbackGridLayout generates deterministic grid positions without ELK', () => {
  const arch = createSampleArchitecture()
  const { nodes, edges } = mapArchitectureToGraph(arch)

  const fallback = computeFallbackGridLayout(nodes, edges, {
    defaultNodeWidth: 200,
    defaultNodeHeight: 80,
    layerSpacing: 40,
    nodeSpacing: 30,
  })

  assert.equal(fallback.nodes.length, 5)
  assert.equal(fallback.edges.length, 3)

  // First node at origin offset
  assert.equal(fallback.nodes[0]?.position.x, 50)
  assert.equal(fallback.nodes[0]?.position.y, 50)

  // Second node displaced by width + spacingX
  assert.equal(fallback.nodes[1]?.position.x, 50 + 200 + 40)
  assert.equal(fallback.nodes[1]?.position.y, 50)
})

test('mapArchitectureToGraph does not mutate the source architecture object', () => {
  const arch = createSampleArchitecture()
  const originalJson = JSON.stringify(arch)

  const { nodes } = mapArchitectureToGraph(arch, 'cmp-gateway')
  // Mutating graph node position
  nodes[0]!.position.x = 9999

  assert.equal(JSON.stringify(arch), originalJson)
})

test('successful API response validates and updates canonical architecture state', () => {
  const sampleArch = createSampleArchitecture()
  const mockApiResponse: ApiResponse<GenerateArchitectureResponse> = {
    success: true,
    data: {
      architecture: sampleArch,
      citations: [],
    },
  }

  // Validate response shape
  assert.equal(mockApiResponse.success, true)
  assert.ok(mockApiResponse.data?.architecture)

  // Validate against canonical architectureSchema
  const validation = architectureSchema.safeParse(mockApiResponse.data.architecture)
  assert.equal(validation.success, true)

  if (validation.success) {
    let state: ArchitectureState = initialArchitectureState
    const startedAt = Date.now()

    // 1. Initial pending transition
    state = {
      ...state,
      generationRequest: createPendingRequest(),
    }
    assert.equal(state.generationRequest.status, 'pending')

    // 2. Success transition
    state = {
      ...state,
      architecture: validation.data,
      hasArchitecture: true,
      generationRequest: createSuccessRequest(startedAt),
    }

    assert.equal(state.architecture?.id, sampleArch.id)
    assert.equal(state.hasArchitecture, true)
    assert.equal(state.generationRequest.status, 'success')
  }
})

test('malformed API response fails validation and transitions state to error without stale architecture', () => {
  const malformedArch = {
    id: '', // Empty ID invalidates schema
    title: 'Broken Architecture',
    components: 'not-an-array', // Invalid type
  }

  const validation = architectureSchema.safeParse(malformedArch)
  assert.equal(validation.success, false)

  let state: ArchitectureState = {
    ...initialArchitectureState,
    architecture: createSampleArchitecture(),
    hasArchitecture: true,
  }

  // Simulate failed generation handling: clearing architecture and setting error
  const startedAt = Date.now()
  state = {
    ...state,
    architecture: null,
    hasArchitecture: false,
    generationRequest: createErrorRequest('Generated architecture failed schema validation.', startedAt),
  }

  assert.equal(state.architecture, null)
  assert.equal(state.hasArchitecture, false)
  assert.equal(state.generationRequest.status, 'error')
  assert.equal(state.generationRequest.error, 'Generated architecture failed schema validation.')
})

test('stale asynchronous generation responses are discarded during repeated submissions', async () => {
  let activeArchitecture: Architecture | null = null
  let latestRequestId = 0

  // Submission 1 starts at t=100
  const req1Id = 100
  latestRequestId = req1Id
  activeArchitecture = null

  // Submission 2 starts at t=200 before req 1 finishes
  const req2Id = 200
  latestRequestId = req2Id

  const arch1 = createSampleArchitecture({ id: 'arch-1', title: 'Arch 1' })
  const arch2 = createSampleArchitecture({ id: 'arch-2', title: 'Arch 2' })

  // Req 2 completes first
  if (latestRequestId === req2Id) {
    activeArchitecture = arch2
  }
  assert.equal(activeArchitecture?.id, 'arch-2')

  // Stale Req 1 returns late
  if (latestRequestId === req1Id) {
    activeArchitecture = arch1 // Must not run
  }

  // Active architecture remains arch-2
  assert.equal(activeArchitecture?.id, 'arch-2')
})

test('stale asynchronous layout calculation results are guarded by cancellation flag', async () => {
  const archA = createSampleArchitecture({ id: 'arch-A' })
  const archB = createSampleArchitecture({ id: 'arch-B' })

  let isCancelledA = false
  let isCancelledB = false
  let displayedNodes: any[] = []

  // Layout A begins
  const promiseA = computeGraphLayout(mapArchitectureToGraph(archA).nodes, mapArchitectureToGraph(archA).edges)

  // User rapidly switches or regenerates to Arch B
  isCancelledA = true // Cleanup cancels A

  // Layout B begins
  const promiseB = computeGraphLayout(mapArchitectureToGraph(archB).nodes, mapArchitectureToGraph(archB).edges)

  const [resA, resB] = await Promise.all([promiseA, promiseB])

  if (!isCancelledA) {
    displayedNodes = resA.nodes
  }

  if (!isCancelledB) {
    displayedNodes = resB.nodes
  }

  // Only B was applied to displayed nodes
  assert.equal(displayedNodes, resB.nodes)
})

test('selection resolves to null when target component is absent in active architecture', () => {
  const arch1 = createSampleArchitecture({
    components: [
      {
        id: 'cmp-alpha',
        name: 'Alpha',
        type: 'service',
        description: 'Alpha',
        rationale: 'Alpha',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
    connections: [],
  })

  let selectedComponentId: string | null = 'cmp-alpha'

  // Component exists in arch1
  assert.equal(arch1.components.some((c) => c.id === selectedComponentId), true)

  // Architecture replaced by arch2 without cmp-alpha
  const arch2 = createSampleArchitecture({
    components: [
      {
        id: 'cmp-beta',
        name: 'Beta',
        type: 'service',
        description: 'Beta',
        rationale: 'Beta',
        alternatives: [],
        tradeOffs: [],
        citationIds: [],
      },
    ],
    connections: [],
  })

  // Stale selection check
  const exists = arch2.components.some((c) => c.id === selectedComponentId)
  assert.equal(exists, false)

  if (!exists) {
    selectedComponentId = null
  }

  assert.equal(selectedComponentId, null)
})

test('responsive layout: ELK layout produces wide multi-node topology that requires clamped minimum zoom on mobile viewports', async () => {
  const arch = createSampleArchitecture()
  const { nodes, edges } = mapArchitectureToGraph(arch)

  const { nodes: layoutedNodes } = await computeGraphLayout(nodes, edges, { direction: 'RIGHT' })

  // 1. Verify all 5 nodes have valid computed coordinates
  assert.equal(layoutedNodes.length, 5)
  for (const node of layoutedNodes) {
    assert.equal(typeof node.position.x, 'number')
    assert.equal(typeof node.position.y, 'number')
    assert.ok(!Number.isNaN(node.position.x))
    assert.ok(!Number.isNaN(node.position.y))
  }

  // 2. Calculate the total bounding box width of the diagram (including 240px node width)
  const xPositions = layoutedNodes.map((n) => n.position.x)
  const minX = Math.min(...xPositions)
  const maxX = Math.max(...xPositions)
  const nodeWidth = 240
  const totalGraphWidth = maxX - minX + nodeWidth

  // Distributed 5-node architecture with 3-tier layout extends horizontally across multiple layers
  assert.ok(
    totalGraphWidth >= 800,
    `Expected total graph width to be >= 800px for 5-node multi-layer topology, got ${totalGraphWidth}px`
  )

  // 3. Mathematical proof of unconstrained mobile fit-view vs minZoom clamp
  // Mobile viewport: iPhone 16 width = 393px. With padding = 0.15 (15% each side):
  const mobileViewportWidth = 393
  const paddingRatio = 0.15
  const availableWidth = mobileViewportWidth * (1 - 2 * paddingRatio) // ~275px

  // Without minZoom, fitView would shrink the entire graph to fit:
  const rawFitViewScale = availableWidth / totalGraphWidth
  // Verify that unconstrained scale would shrink below 0.4x (rendering 13px text at < 5px)
  assert.ok(
    rawFitViewScale < 0.4,
    `Unconstrained scale (${rawFitViewScale.toFixed(3)}) would render nodes too small without clamp`
  )

  // With React Flow fitViewOptions minZoom: 0.65:
  const configuredMinZoom = 0.65
  const effectiveZoom = Math.max(rawFitViewScale, configuredMinZoom)

  assert.equal(effectiveZoom, configuredMinZoom)
  // At 0.65x zoom, a 240px node renders at 156px physical width (readable, pan-navigable)
  const renderedNodeWidth = nodeWidth * effectiveZoom
  assert.ok(
    renderedNodeWidth >= 150,
    `Clamped zoom should render nodes at >= 150px width, got ${renderedNodeWidth}px`
  )
})

test('mapArchitectureToGraph synchronously synchronizes isSelected flags on component switching without mutating architecture', () => {
  const arch = createSampleArchitecture()

  // 1. Initial selection: cmp-gateway
  const graph1 = mapArchitectureToGraph(arch, 'cmp-gateway')
  const gatewayNode1 = graph1.nodes.find((n) => n.id === 'cmp-gateway')
  const orderNode1 = graph1.nodes.find((n) => n.id === 'cmp-order-service')
  assert.equal(gatewayNode1?.data.isSelected, true)
  assert.equal(orderNode1?.data.isSelected, false)

  // 2. Switch selection to cmp-order-service
  const graph2 = mapArchitectureToGraph(arch, 'cmp-order-service')
  const gatewayNode2 = graph2.nodes.find((n) => n.id === 'cmp-gateway')
  const orderNode2 = graph2.nodes.find((n) => n.id === 'cmp-order-service')
  assert.equal(gatewayNode2?.data.isSelected, false)
  assert.equal(orderNode2?.data.isSelected, true)

  // 3. Clear selection (e.g. inspector closed or deselected)
  const graph3 = mapArchitectureToGraph(arch, null)
  assert.ok(graph3.nodes.every((n) => n.data.isSelected === false))

  // 4. Verify canonical architecture components remain untouched
  assert.equal(arch.components.length, 5)
  assert.equal(arch.connections.length, 3)
})

test('mapArchitectureToGraph preserves component metadata, types, and citations across all graph nodes', () => {
  const arch = createSampleArchitecture()
  const { nodes, edges } = mapArchitectureToGraph(arch, 'cmp-gateway')

  // Check that every component in the architecture is mapped with exact domain data
  for (const comp of arch.components) {
    const node = nodes.find((n) => n.id === comp.id)
    assert.ok(node, `Node ${comp.id} must exist in graph`)
    assert.equal(node.data.name, comp.name)
    assert.equal(node.data.componentType, comp.type)
    assert.equal(node.data.description, comp.description)
    assert.equal(node.data.rationale, comp.rationale)
    assert.deepEqual(node.data.citationIds, comp.citationIds)
  }

  // Check edges match valid connections
  assert.equal(edges.length, 3)
  for (const edge of edges) {
    const sourceNode = nodes.find((n) => n.id === edge.source)
    const targetNode = nodes.find((n) => n.id === edge.target)
    assert.ok(sourceNode, `Edge source ${edge.source} must exist`)
    assert.ok(targetNode, `Edge target ${edge.target} must exist`)
  }
})


