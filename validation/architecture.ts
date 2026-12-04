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
} from '../domain/index.ts'
import { DOMAIN_LIMITS } from '../domain/index.ts'
import { citationSchema } from './citation.ts'
import { requirementsSchema } from './requirements.ts'

function isSafeMetadataValue(val: unknown, depth = 1): boolean {
  if (depth > DOMAIN_LIMITS.MAX_METADATA_DEPTH) return false
  if (val === null || typeof val === 'boolean') {
    return true
  }
  if (typeof val === 'number') {
    return Number.isFinite(val)
  }
  if (typeof val === 'string') {
    return val.length <= 2000
  }
  if (Array.isArray(val)) {
    if (val.length > DOMAIN_LIMITS.MAX_METADATA_ENTRIES) return false
    return val.every((item) => isSafeMetadataValue(item, depth + 1))
  }
  if (typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>)
    if (entries.length > DOMAIN_LIMITS.MAX_METADATA_ENTRIES) return false
    return entries.every(([k, v]) => k.length <= 100 && isSafeMetadataValue(v, depth + 1))
  }
  return false
}

export const safeMetadataSchema = z.record(z.string().max(100), z.unknown()).refine(
  (data) => {
    const entries = Object.entries(data)
    if (entries.length > DOMAIN_LIMITS.MAX_METADATA_ENTRIES) return false
    return entries.every(([, v]) => isSafeMetadataValue(v, 1))
  },
  {
    message: `Metadata must not exceed ${DOMAIN_LIMITS.MAX_METADATA_ENTRIES} entries or depth of ${DOMAIN_LIMITS.MAX_METADATA_DEPTH}`,
  }
)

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
  name: z.string().min(1, 'Alternative name cannot be empty').max(DOMAIN_LIMITS.MAX_COMPONENT_NAME_CHARS),
  rationale: z.string().max(1000).optional(),
})

/**
 * Validation schema for discrete architectural components.
 */
export const architectureComponentSchema: z.ZodType<ArchitectureComponent> = z.object({
  id: z.string().min(1, 'Component id cannot be empty').max(100),
  name: z.string().min(1, 'Component name cannot be empty').max(DOMAIN_LIMITS.MAX_COMPONENT_NAME_CHARS),
  type: componentTypeSchema,
  description: z.string().max(DOMAIN_LIMITS.MAX_COMPONENT_DESCRIPTION_CHARS),
  rationale: z.string().max(DOMAIN_LIMITS.MAX_COMPONENT_RATIONALE_CHARS),
  alternatives: z.array(componentAlternativeSchema).max(20),
  tradeOffs: z.array(z.string().max(500)).max(30),
  citationIds: z.array(z.string().max(100)).max(30),
  sourceChunkIds: z.array(z.string().max(100)).max(30).optional(),
  metadata: safeMetadataSchema.optional(),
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
  name: z
    .string()
    .min(1, 'Custom protocol name cannot be empty')
    .max(128, 'Custom protocol name cannot exceed 128 characters'),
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
  id: z.string().min(1, 'Connection id cannot be empty').max(100),
  sourceComponentId: z.string().min(1, 'Source component id cannot be empty').max(100),
  targetComponentId: z.string().min(1, 'Target component id cannot be empty').max(100),
  protocol: connectionProtocolSchema.optional(),
  description: z.string().max(DOMAIN_LIMITS.MAX_CONNECTION_DESCRIPTION_CHARS),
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
  stepNumber: z.number().int().min(1).max(DOMAIN_LIMITS.MAX_DATA_FLOW_STEPS_COUNT),
  componentId: z.string().min(1, 'Data flow step componentId cannot be empty').max(100),
  targetComponentId: z.string().max(100).optional(),
  action: z.string().max(DOMAIN_LIMITS.MAX_DATA_FLOW_ACTION_CHARS),
  payload: z.string().max(1000).optional(),
})

/**
 * Validation schema for end-to-end data flows.
 */
export const dataFlowSchema: z.ZodType<DataFlow> = z.object({
  id: z.string().min(1, 'Data flow id cannot be empty').max(100),
  name: z.string().min(1, 'Data flow name cannot be empty').max(DOMAIN_LIMITS.MAX_DATA_FLOW_NAME_CHARS),
  description: z.string().max(DOMAIN_LIMITS.MAX_DATA_FLOW_DESCRIPTION_CHARS),
  type: dataFlowTypeSchema.optional(),
  componentIds: z.array(z.string().max(100)).max(30),
  steps: z.array(dataFlowStepSchema).max(DOMAIN_LIMITS.MAX_DATA_FLOW_STEPS_COUNT),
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
  id: z.string().min(1, 'Risk id cannot be empty').max(100),
  title: z.string().min(1, 'Risk title cannot be empty').max(DOMAIN_LIMITS.MAX_RISK_TITLE_CHARS),
  category: riskCategorySchema,
  severity: riskSeveritySchema,
  description: z.string().max(DOMAIN_LIMITS.MAX_RISK_DESCRIPTION_CHARS),
  mitigation: z.string().max(DOMAIN_LIMITS.MAX_RISK_MITIGATION_CHARS).optional(),
  affectedComponentIds: z.array(z.string().max(100)).max(30).optional(),
})

/**
 * Canonical Architecture model validation schema.
 */
export const architectureSchema: z.ZodType<Architecture> = z.object({
  id: z.string().min(1, 'Architecture id cannot be empty').max(100),
  title: z.string().min(1, 'Architecture title cannot be empty').max(DOMAIN_LIMITS.MAX_SYSTEM_NAME_CHARS),
  summary: z.string().max(DOMAIN_LIMITS.MAX_SYSTEM_DESCRIPTION_CHARS),
  assumptions: z
    .array(z.string().max(DOMAIN_LIMITS.MAX_ASSUMPTION_CHARS))
    .max(DOMAIN_LIMITS.MAX_ASSUMPTIONS_COUNT),
  requirements: requirementsSchema,
  components: z.array(architectureComponentSchema).max(DOMAIN_LIMITS.MAX_COMPONENTS_COUNT),
  connections: z.array(componentConnectionSchema).max(DOMAIN_LIMITS.MAX_CONNECTIONS_COUNT),
  dataFlows: z.array(dataFlowSchema).max(DOMAIN_LIMITS.MAX_DATA_FLOWS_COUNT),
  risks: z.array(architectureRiskSchema).max(DOMAIN_LIMITS.MAX_RISKS_COUNT),
  citations: z.array(citationSchema).max(DOMAIN_LIMITS.MAX_CITATIONS_COUNT),
  createdAt: z.number().finite().nonnegative().optional(),
  version: z.string().max(50).optional(),
})
