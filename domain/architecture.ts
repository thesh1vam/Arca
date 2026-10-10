/**
 * Canonical Architecture Domain Model (Phase 2.3)
 *
 * Defines the synthesized architecture graph including components, connections,
 * data flows, risks, assumptions, grounding citations, and requirements linkage.
 */

import type { Citation } from './citation'
import type { Requirements } from './requirements'

/**
 * Standardized distributed systems component categories.
 */
export type ComponentType =
  | 'client'
  | 'gateway'
  | 'load-balancer'
  | 'service'
  | 'database'
  | 'cache'
  | 'queue'
  | 'event-stream'
  | 'storage'
  | 'worker'
  | 'cdn'
  | 'external'
  | 'other'

/**
 * An alternative technology or pattern considered alongside the chosen component.
 */
export interface ComponentAlternative {
  readonly name: string
  readonly rationale?: string
}

/**
 * Discrete architectural node with identity, design justification, and grounding citations.
 */
export interface ArchitectureComponent {
  /** Stable unique component identifier */
  readonly id: string
  /** Human-readable component name */
  readonly name: string
  /** Component typology */
  readonly type: ComponentType
  /** Functional description of the component's role */
  readonly description: string
  /** Architectural justification for choosing this component */
  readonly rationale: string
  /** Evaluated architectural or technological alternatives */
  readonly alternatives: readonly ComponentAlternative[]
  /** Key engineering trade-offs accepted with this choice */
  readonly tradeOffs: readonly string[]
  /** Identifiers of supporting citations grounding this component */
  readonly citationIds: readonly string[]
  /** Optional raw chunk references from retrieval */
  readonly sourceChunkIds?: readonly string[]
  /** Flexible component metadata */
  readonly metadata?: Readonly<Record<string, unknown>>
}

/**
 * Well-known communication protocols and transport mechanisms.
 */
export type KnownConnectionProtocol =
  | 'http'
  | 'https'
  | 'grpc'
  | 'websocket'
  | 'tcp'
  | 'udp'
  | 'graphql'
  | 'kafka'
  | 'amqp'
  | 'sql'
  | 'redis'
  | 'custom'

/**
 * Structured representation for a custom or proprietary communication protocol.
 */
export interface CustomConnectionProtocol {
  readonly kind: 'custom'
  readonly name: string
}

/**
 * Communication protocol or transport method.
 * Combines well-known protocol literals with an explicit, distinguishable custom protocol representation.
 */
export type ConnectionProtocol = KnownConnectionProtocol | CustomConnectionProtocol

/**
 * Directional or bidirectional communication link between two architecture components.
 */
export interface ComponentConnection {
  /** Stable unique connection identifier */
  readonly id: string
  /** Originating component identifier */
  readonly sourceComponentId: string
  /** Destination component identifier */
  readonly targetComponentId: string
  /** Communication protocol or transport method */
  readonly protocol?: ConnectionProtocol
  /** Description of the communication semantic or relationship */
  readonly description: string
  /** Whether communication flows bidirectionally */
  readonly isBidirectional?: boolean
  /** Whether communication is asynchronous / non-blocking */
  readonly isAsync?: boolean
}

/**
 * Typology of data interaction or transmission.
 */
export type DataFlowType =
  | 'read'
  | 'write'
  | 'sync'
  | 'async'
  | 'batch'
  | 'event'

/**
 * Discrete hop or operation within an end-to-end data flow.
 */
export interface DataFlowStep {
  readonly stepNumber: number
  readonly componentId: string
  readonly targetComponentId?: string
  readonly action: string
  readonly payload?: string
}

/**
 * Meaningful sequence representing data moving through the system.
 */
export interface DataFlow {
  /** Stable unique data flow identifier */
  readonly id: string
  /** Human-readable flow name */
  readonly name: string
  /** Comprehensive description of the end-to-end process */
  readonly description: string
  /** Data flow categorization */
  readonly type?: DataFlowType
  /** Ordered list of participating component identifiers */
  readonly componentIds: readonly string[]
  /** Sequential steps executed during the flow */
  readonly steps: readonly DataFlowStep[]
}

/**
 * Architectural risk typology covering bottlenecks, reliability, and security concerns.
 */
export type RiskCategory =
  | 'bottleneck'
  | 'failure-mode'
  | 'single-point-of-failure'
  | 'data-loss'
  | 'latency'
  | 'scalability'
  | 'security'
  | 'consistency'
  | 'other'

/**
 * Severity level of an identified architectural risk.
 */
export type RiskSeverity =
  | 'low'
  | 'medium'
  | 'high'
  | 'critical'

/**
 * Identified architectural risk, concern, or failure mode.
 */
export interface ArchitectureRisk {
  /** Stable unique risk identifier */
  readonly id: string
  /** Risk title or summary */
  readonly title: string
  /** Risk categorization */
  readonly category: RiskCategory
  /** Impact severity assessment */
  readonly severity: RiskSeverity
  /** Detailed description of the vulnerability, bottleneck, or failure condition */
  readonly description: string
  /** Recommended mitigation or architectural resolution */
  readonly mitigation?: string
  /** Identifiers of components where this risk manifests */
  readonly affectedComponentIds?: readonly string[]
}

/**
 * Canonical Architecture Model representing the complete synthesized system design.
 */
export interface Architecture {
  /** Stable unique architecture identifier */
  readonly id: string
  /** System design title */
  readonly title: string
  /** High-level executive design summary */
  readonly summary: string
  /** Core foundational assumptions of the design */
  readonly assumptions: readonly string[]
  /** Structured system requirements guiding the design */
  readonly requirements: Requirements
  /** Set of architectural components */
  readonly components: readonly ArchitectureComponent[]
  /** Inter-component connections */
  readonly connections: readonly ComponentConnection[]
  /** Key data flows across components */
  readonly dataFlows: readonly DataFlow[]
  /** Identified risks, bottlenecks, and failure modes */
  readonly risks: readonly ArchitectureRisk[]
  /** Grounding citations supporting decisions in this architecture */
  readonly citations: readonly Citation[]
  /** Epoch timestamp of generation */
  readonly createdAt?: number
  /** Semantic design version identifier */
  readonly version?: string
}
