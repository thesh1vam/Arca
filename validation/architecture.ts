/**
 * Architecture Validation Schemas (Phase 2.5)
 *
 * Runtime Zod schemas validating synthesized architecture graphs, components,
 * connections, data flows, risks, and citation associations.
 */

import { z } from 'zod'
import type {
  Architecture,
  ArchitectureComponent,
  ArchitectureRisk,
  ComponentAlternative,
  ComponentConnection,
  ComponentType,
  ConnectionProtocol,
  CustomConnectionProtocol,
  DataFlow,
  DataFlowStep,
  DataFlowType,
  KnownConnectionProtocol,
  RiskCategory,
  RiskSeverity,
} from '@/domain'
import { citationSchema } from './citation.ts'
import { requirementsSchema } from './requirements.ts'

/**
 * Validation schema for standardized component typology.
 */
export const componentTypeSchema: z.ZodType<ComponentType> = z.enum([
  'client',
  'gateway',
  'load-balancer',
  'service',
  'database',
  'cache',
  'queue',
  'event-stream',
  'storage',
  'worker',
  'cdn',
  'external',
  'other',
])

/**
 * Validation schema for architectural technology alternatives.
 */
export const componentAlternativeSchema: z.ZodType<ComponentAlternative> = z.object({
  name: z.string().min(1, 'Alternative name cannot be empty'),
  rationale: z.string().optional(),
})

/**
 * Validation schema for discrete architectural components.
 */
export const architectureComponentSchema: z.ZodType<ArchitectureComponent> = z.object({
  id: z.string().min(1, 'Component id cannot be empty'),
  name: z.string().min(1, 'Component name cannot be empty'),
  type: componentTypeSchema,
  description: z.string(),
  rationale: z.string(),
  alternatives: z.array(componentAlternativeSchema),
  tradeOffs: z.array(z.string()),
  citationIds: z.array(z.string()),
  sourceChunkIds: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Validation schema for well-known connection protocols.
 */
export const knownConnectionProtocolSchema: z.ZodType<KnownConnectionProtocol> = z.enum([
  'http',
  'https',
  'grpc',
  'websocket',
  'tcp',
  'udp',
  'graphql',
  'kafka',
  'amqp',
  'sql',
  'redis',
  'custom',
])

/**
 * Validation schema for explicit custom connection protocols.
 */
export const customConnectionProtocolSchema: z.ZodType<CustomConnectionProtocol> = z.object({
  kind: z.literal('custom'),
  name: z.string().min(1, 'Custom protocol name cannot be empty'),
})

/**
 * Validation schema for connection protocols (known literal or structured custom).
 */
export const connectionProtocolSchema: z.ZodType<ConnectionProtocol> = z.union([
  knownConnectionProtocolSchema,
  customConnectionProtocolSchema,
])

/**
 * Validation schema for inter-component connections.
 */
export const componentConnectionSchema: z.ZodType<ComponentConnection> = z.object({
  id: z.string().min(1, 'Connection id cannot be empty'),
  sourceComponentId: z.string().min(1, 'Source component id cannot be empty'),
  targetComponentId: z.string().min(1, 'Target component id cannot be empty'),
  protocol: connectionProtocolSchema.optional(),
  description: z.string(),
  isBidirectional: z.boolean().optional(),
  isAsync: z.boolean().optional(),
})

/**
 * Validation schema for data flow categorization.
 */
export const dataFlowTypeSchema: z.ZodType<DataFlowType> = z.enum([
  'read',
  'write',
  'sync',
  'async',
  'batch',
  'event',
])

/**
 * Validation schema for individual data flow steps.
 */
export const dataFlowStepSchema: z.ZodType<DataFlowStep> = z.object({
  stepNumber: z.number().int().min(1),
  componentId: z.string().min(1, 'Data flow step componentId cannot be empty'),
  targetComponentId: z.string().optional(),
  action: z.string(),
  payload: z.string().optional(),
})

/**
 * Validation schema for end-to-end data flows.
 */
export const dataFlowSchema: z.ZodType<DataFlow> = z.object({
  id: z.string().min(1, 'Data flow id cannot be empty'),
  name: z.string().min(1, 'Data flow name cannot be empty'),
  description: z.string(),
  type: dataFlowTypeSchema.optional(),
  componentIds: z.array(z.string()),
  steps: z.array(dataFlowStepSchema),
})

/**
 * Validation schema for architectural risk categories.
 */
export const riskCategorySchema: z.ZodType<RiskCategory> = z.enum([
  'bottleneck',
  'failure-mode',
  'single-point-of-failure',
  'data-loss',
  'latency',
  'scalability',
  'security',
  'consistency',
  'other',
])

/**
 * Validation schema for architectural risk severity levels.
 */
export const riskSeveritySchema: z.ZodType<RiskSeverity> = z.enum([
  'low',
  'medium',
  'high',
  'critical',
])

/**
 * Validation schema for architectural risks.
 */
export const architectureRiskSchema: z.ZodType<ArchitectureRisk> = z.object({
  id: z.string().min(1, 'Risk id cannot be empty'),
  title: z.string().min(1, 'Risk title cannot be empty'),
  category: riskCategorySchema,
  severity: riskSeveritySchema,
  description: z.string(),
  mitigation: z.string().optional(),
  affectedComponentIds: z.array(z.string()).optional(),
})

/**
 * Canonical Architecture model validation schema.
 */
export const architectureSchema: z.ZodType<Architecture> = z.object({
  id: z.string().min(1, 'Architecture id cannot be empty'),
  title: z.string().min(1, 'Architecture title cannot be empty'),
  summary: z.string(),
  assumptions: z.array(z.string()),
  requirements: requirementsSchema,
  components: z.array(architectureComponentSchema),
  connections: z.array(componentConnectionSchema),
  dataFlows: z.array(dataFlowSchema),
  risks: z.array(architectureRiskSchema),
  citations: z.array(citationSchema),
  createdAt: z.number().optional(),
  version: z.string().optional(),
})
