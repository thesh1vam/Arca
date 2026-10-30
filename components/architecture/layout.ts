/**
 * Arca Automatic Graph Layout Engine (Phase 7)
 *
 * Computes deterministic layered positions for architecture graph nodes
 * using ELK.js (Sugiyama layout algorithm):
 * - Directional hierarchy tailored to distributed systems (default: Left-to-Right 'RIGHT').
 * - Handles disconnected nodes, cyclic flows, and arbitrary node counts gracefully.
 * - Non-blocking asynchronous calculation decoupled from rendering.
 * - Safe fallback grid layout if ELK encounters unexpected failures.
 */

import ElkConstructor, { type ELK, type ElkNode, type ElkExtendedEdge } from 'elkjs/lib/elk.bundled.js'
import { DOMAIN_LIMITS } from '../../domain/limits.ts'
import type { ArchitectureEdge, ArchitectureNode, GraphLayoutOptions } from './types.ts'

const DEFAULT_NODE_WIDTH = 240
const DEFAULT_NODE_HEIGHT = 100
const DEFAULT_LAYER_SPACING = 80
const DEFAULT_NODE_SPACING = 50

// Lazy singleton instance of ELK
let elkInstance: ELK | null = null

function getElk(): ELK {
  if (!elkInstance) {
    elkInstance = new ElkConstructor()
  }
  return elkInstance
}

/**
 * Computes a deterministic grid layout as a reliable fallback
 * in case of ELK layout failure or headless test environments.
 */
export function computeFallbackGridLayout(
  nodes: readonly ArchitectureNode[],
  edges: readonly ArchitectureEdge[],
  options?: GraphLayoutOptions
): { nodes: ArchitectureNode[]; edges: ArchitectureEdge[] } {
  const width = options?.defaultNodeWidth ?? DEFAULT_NODE_WIDTH
  const height = options?.defaultNodeHeight ?? DEFAULT_NODE_HEIGHT
  const spacingX = options?.layerSpacing ?? DEFAULT_LAYER_SPACING
  const spacingY = options?.nodeSpacing ?? DEFAULT_NODE_SPACING
  const columns = Math.max(1, Math.ceil(Math.sqrt(nodes.length * 1.5)))

  const positionedNodes: ArchitectureNode[] = nodes.map((node, index) => {
    const col = index % columns
    const row = Math.floor(index / columns)
    return {
      ...node,
      position: {
        x: 50 + col * (width + spacingX),
        y: 50 + row * (height + spacingY),
      },
    }
  })

  return {
    nodes: positionedNodes,
    edges: [...edges],
  }
}

/**
 * Computes automated layered graph layout for architecture nodes and edges.
 *
 * @param nodes React Flow nodes to position.
 * @param edges React Flow edges connecting the nodes.
 * @param options Layout direction, spacing, and dimensions.
 * @returns Repositioned nodes and edges.
 */
export async function computeGraphLayout(
  nodes: readonly ArchitectureNode[],
  edges: readonly ArchitectureEdge[],
  options?: GraphLayoutOptions
): Promise<{ nodes: ArchitectureNode[]; edges: ArchitectureEdge[] }> {
  // Edge case 1: Empty graph
  if (!nodes || nodes.length === 0) {
    return { nodes: [], edges: [] }
  }

  // Bounds check: Do not feed oversized graphs to ELK layout engine
  if (nodes.length > DOMAIN_LIMITS.MAX_GRAPH_NODES) {
    throw new Error(
      `Graph node count (${nodes.length}) exceeds maximum layout limit of ${DOMAIN_LIMITS.MAX_GRAPH_NODES}`
    )
  }
  if (edges.length > DOMAIN_LIMITS.MAX_GRAPH_EDGES) {
    throw new Error(
      `Graph edge count (${edges.length}) exceeds maximum layout limit of ${DOMAIN_LIMITS.MAX_GRAPH_EDGES}`
    )
  }

  // Edge case 2: Single node
  if (nodes.length === 1) {
    const single = nodes[0]
    if (!single) return { nodes: [], edges: [] }
    return {
      nodes: [
        {
          ...single,
          position: { x: 50, y: 50 },
        },
      ],
      edges: [],
    }
  }

  const direction = options?.direction ?? 'RIGHT'
  const layerSpacing = options?.layerSpacing ?? DEFAULT_LAYER_SPACING
  const nodeSpacing = options?.nodeSpacing ?? DEFAULT_NODE_SPACING
  const defaultWidth = options?.defaultNodeWidth ?? DEFAULT_NODE_WIDTH
  const defaultHeight = options?.defaultNodeHeight ?? DEFAULT_NODE_HEIGHT

  // Build ELK graph representation
  const elkGraph: ElkNode = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.spacing.nodeNode': String(nodeSpacing),
      'elk.layered.spacing.nodeNodeBetweenLayers': String(layerSpacing),
      'elk.spacing.edgeEdge': '25',
      'elk.spacing.edgeNode': '30',
      'elk.layered.cycleBreaking.strategy': 'GREEDY',
      'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
    },
    children: nodes.map((n) => ({
      id: n.id,
      width: n.measured?.width ?? defaultWidth,
      height: n.measured?.height ?? defaultHeight,
    })),
    edges: edges.map(
      (e): ElkExtendedEdge => ({
        id: e.id,
        sources: [e.source],
        targets: [e.target],
      })
    ),
  }

  try {
    const elk = getElk()
    const layoutedGraph = await elk.layout(elkGraph)

    if (!layoutedGraph.children || layoutedGraph.children.length === 0) {
      return computeFallbackGridLayout(nodes, edges, options)
    }

    const positionMap = new Map<string, { x: number; y: number }>()
    for (const child of layoutedGraph.children) {
      if (typeof child.x === 'number' && typeof child.y === 'number') {
        positionMap.set(child.id, { x: child.x, y: child.y })
      }
    }

    const positionedNodes = nodes.map((node) => {
      const pos = positionMap.get(node.id)
      return {
        ...node,
        position: pos ?? { x: 50, y: 50 },
      }
    })

    return {
      nodes: positionedNodes,
      edges: [...edges],
    }
  } catch {
    // Graceful fallback to deterministic grid layout if ELK fails
    return computeFallbackGridLayout(nodes, edges, options)
  }
}
