/**
 * Arca Architecture-to-Graph Adapter (Phase 7)
 *
 * Pure, deterministic adapter converting canonical Architecture domain models
 * into React Flow nodes and edges:
 * - Preserves stable component and connection identifiers.
 * - Maps component types to visual presentation variants.
 * - Extracts connection protocol labels and metadata.
 * - Strictly validates connection endpoints against declared components.
 * - Disallows self-connections and filters out dangling edges.
 * - Treats the canonical architecture model as immutable source of truth.
 */

import type { Architecture, ComponentConnection, ConnectionProtocol } from '@/domain/architecture'
import {
  getPresentationVariant,
  type ArchitectureEdge,
  type ArchitectureNode,
} from './types.ts'

export interface GraphAdapterResult {
  readonly nodes: readonly ArchitectureNode[]
  readonly edges: readonly ArchitectureEdge[]
}

/**
 * Formats a ConnectionProtocol value into a human-readable label.
 */
export function formatProtocolLabel(protocol?: ConnectionProtocol): string {
  if (!protocol) return ''
  if (typeof protocol === 'object' && protocol !== null) {
    return protocol.name.toUpperCase()
  }
  return protocol.toUpperCase()
}

/**
 * Maps a canonical Architecture domain model to React Flow nodes and edges.
 *
 * @param architecture The validated canonical architecture domain model.
 * @param selectedComponentId Optional ID of the currently selected component.
 * @returns Strongly typed nodes and edges ready for layout and rendering.
 */
export function mapArchitectureToGraph(
  architecture: Architecture | null | undefined,
  selectedComponentId?: string | null
): GraphAdapterResult {
  if (!architecture || !Array.isArray(architecture.components) || architecture.components.length === 0) {
    return {
      nodes: [],
      edges: [],
    }
  }

  // 1. Build Nodes and index valid component IDs
  const validComponentIds = new Set<string>()
  const nodes: ArchitectureNode[] = []

  for (const component of architecture.components) {
    if (!component || !component.id || typeof component.id !== 'string') {
      continue
    }

    const trimmedId = component.id.trim()
    if (!trimmedId || validComponentIds.has(trimmedId)) {
      continue
    }

    validComponentIds.add(trimmedId)
    const isSelected = selectedComponentId === trimmedId

    nodes.push({
      id: trimmedId,
      type: 'architectureComponent',
      position: { x: 0, y: 0 }, // Assigned by layout engine
      data: {
        id: trimmedId,
        name: component.name,
        componentType: component.type,
        presentationVariant: getPresentationVariant(component.type),
        description: component.description,
        rationale: component.rationale,
        alternatives: component.alternatives ?? [],
        tradeOffs: component.tradeOffs ?? [],
        citationIds: component.citationIds ?? [],
        sourceChunkIds: component.sourceChunkIds ?? [],
        isSelected,
      },
    })
  }

  // 2. Build Edges strictly validating endpoints
  const edges: ArchitectureEdge[] = []
  const seenEdgeIds = new Set<string>()

  const rawConnections: readonly ComponentConnection[] = Array.isArray(architecture.connections)
    ? architecture.connections
    : []

  for (const conn of rawConnections) {
    if (!conn || !conn.id || typeof conn.id !== 'string') {
      continue
    }

    const edgeId = conn.id.trim()
    if (!edgeId || seenEdgeIds.has(edgeId)) {
      continue
    }

    const sourceId = conn.sourceComponentId?.trim()
    const targetId = conn.targetComponentId?.trim()

    // Validate connection endpoints exist in declared components
    if (!sourceId || !targetId || !validComponentIds.has(sourceId) || !validComponentIds.has(targetId)) {
      continue
    }

    // Disallow self-connections (in accordance with domain integrity)
    if (sourceId === targetId) {
      continue
    }

    seenEdgeIds.add(edgeId)
    const protocolLabel = formatProtocolLabel(conn.protocol)

    edges.push({
      id: edgeId,
      source: sourceId,
      target: targetId,
      type: 'smoothstep',
      animated: Boolean(conn.isAsync),
      label: protocolLabel || undefined,
      data: {
        id: edgeId,
        sourceComponentId: sourceId,
        targetComponentId: targetId,
        protocol: conn.protocol,
        protocolLabel,
        description: conn.description,
        isBidirectional: Boolean(conn.isBidirectional),
        isAsync: Boolean(conn.isAsync),
      },
      style: {
        stroke: conn.isAsync ? '#cfc5bb' : '#58423c',
        strokeWidth: 1.5,
      },
    })
  }

  return {
    nodes,
    edges,
  }
}
