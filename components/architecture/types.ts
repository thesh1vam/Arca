/**
 * Arca Architecture Visualization Types (Phase 7)
 *
 * Defines node data, edge data, layout options, and presentation variants
 * for rendering canonical architecture domain models inside React Flow.
 */

import type { Node, Edge } from '@xyflow/react'
import type {
  ComponentAlternative,
  ComponentType,
  ConnectionProtocol,
} from '@/domain/architecture'

/**
 * Visual presentation categories mapping domain component types to design accents.
 */
export type ComponentPresentationVariant =
  | 'gateway'
  | 'service'
  | 'database'
  | 'cache'
  | 'queue'
  | 'storage'
  | 'external'
  | 'default'

/**
 * Maps a domain ComponentType to its corresponding visual presentation variant.
 */
export function getPresentationVariant(type: ComponentType): ComponentPresentationVariant {
  switch (type) {
    case 'gateway':
    case 'load-balancer':
      return 'gateway'
    case 'service':
    case 'worker':
    case 'client':
      return 'service'
    case 'database':
      return 'database'
    case 'cache':
      return 'cache'
    case 'queue':
    case 'event-stream':
      return 'queue'
    case 'storage':
    case 'cdn':
      return 'storage'
    case 'external':
      return 'external'
    default:
      return 'default'
  }
}

/**
 * React Flow node data payload for an architectural component.
 * Decoupled from the canonical Architecture domain model to avoid direct mutations.
 */
export interface ArchitectureNodeData extends Record<string, unknown> {
  readonly id: string
  readonly name: string
  readonly componentType: ComponentType
  readonly presentationVariant: ComponentPresentationVariant
  readonly description: string
  readonly rationale: string
  readonly alternatives: readonly ComponentAlternative[]
  readonly tradeOffs: readonly string[]
  readonly citationIds: readonly string[]
  readonly sourceChunkIds?: readonly string[]
  readonly isSelected?: boolean
}

/**
 * Strongly-typed React Flow Node for Arca architecture components.
 */
export type ArchitectureNode = Node<ArchitectureNodeData, 'architectureComponent'>

/**
 * React Flow edge data payload for an inter-component connection.
 */
export interface ArchitectureEdgeData extends Record<string, unknown> {
  readonly id: string
  readonly sourceComponentId: string
  readonly targetComponentId: string
  readonly protocol?: ConnectionProtocol
  readonly protocolLabel: string
  readonly description: string
  readonly isBidirectional?: boolean
  readonly isAsync?: boolean
}

/**
 * Strongly-typed React Flow Edge for Arca architecture connections.
 */
export type ArchitectureEdge = Edge<ArchitectureEdgeData>

/**
 * Configuration options for the automatic graph layout engine.
 */
export interface GraphLayoutOptions {
  /** Layout direction: 'RIGHT' (horizontal) or 'DOWN' (vertical). Default 'RIGHT'. */
  readonly direction?: 'RIGHT' | 'DOWN'
  /** Horizontal or layer spacing between node layers. Default 80. */
  readonly layerSpacing?: number
  /** Spacing between adjacent nodes within the same layer. Default 50. */
  readonly nodeSpacing?: number
  /** Expected node width for layout approximation. Default 240. */
  readonly defaultNodeWidth?: number
  /** Expected node height for layout approximation. Default 100. */
  readonly defaultNodeHeight?: number
}
