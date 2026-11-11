/**
 * Arca Requirements & Constraints Adapter (Phase 1.3)
 *
 * Provides pure functional transformation, validation, and zero-fabrication
 * extraction of synthesized requirements for the Architecture Workspace.
 */

import type {
  AssumptionItem,
  FunctionalRequirement,
  NonFunctionalRequirement,
  Requirements,
  ScaleParameters,
  StructuredAssumption,
  SystemConstraint,
} from '@/domain/requirements'

export interface FormattedScaleItem {
  readonly dailyActiveUsers: string
  readonly peakThroughput: string
  readonly storageGrowth: string
  readonly isConfigured: boolean
}

export interface FormattedFunctionalItem {
  readonly id: string
  readonly description: string
  readonly priority?: string
}

export interface FormattedNonFunctionalItem {
  readonly id: string
  readonly category: string
  readonly description: string
  readonly metric: string
  readonly target: string
  readonly tolerance?: string
}

export interface FormattedConstraintItem {
  readonly id: string
  readonly category: string
  readonly description: string
  readonly rationale?: string
}

export interface FormattedAssumptionItem {
  readonly id?: string
  readonly category?: string
  readonly description: string
  readonly impact?: string
  readonly validationApproach?: string
  readonly isUnconfirmed: true
}

export interface FormattedRequirements {
  readonly systemName: string
  readonly description?: string
  readonly scale: FormattedScaleItem
  readonly functional: readonly FormattedFunctionalItem[]
  readonly nonFunctional: readonly FormattedNonFunctionalItem[]
  readonly constraints: readonly FormattedConstraintItem[]
  readonly assumptions: readonly FormattedAssumptionItem[]
  readonly isAvailable: boolean
}

export function isStructuredAssumption(item: AssumptionItem): item is StructuredAssumption {
  return typeof item === 'object' && item !== null && 'description' in item
}

/**
 * Extracts and formats scale parameters. Never fabricates default values.
 * Returns 'Not specified' for omitted individual metrics.
 */
export function formatScaleParameters(scale?: ScaleParameters): FormattedScaleItem {
  if (!scale) {
    return {
      dailyActiveUsers: 'Not specified',
      peakThroughput: 'Not specified',
      storageGrowth: 'Not specified',
      isConfigured: false,
    }
  }

  const hasAny =
    scale.dailyActiveUsers !== undefined ||
    scale.peakThroughput !== undefined ||
    scale.storageGrowth !== undefined

  return {
    dailyActiveUsers:
      scale.dailyActiveUsers !== undefined ? String(scale.dailyActiveUsers) : 'Not specified',
    peakThroughput:
      scale.peakThroughput !== undefined ? String(scale.peakThroughput) : 'Not specified',
    storageGrowth:
      scale.storageGrowth !== undefined ? String(scale.storageGrowth) : 'Not specified',
    isConfigured: hasAny,
  }
}

/**
 * Formats functional requirements preserving verified priorities.
 */
export function formatFunctionalRequirements(
  items?: readonly FunctionalRequirement[]
): readonly FormattedFunctionalItem[] {
  if (!items || items.length === 0) return []
  return items.map((req, idx) => ({
    id: req.id || `FN.${idx + 1}`,
    description: req.description,
    priority: req.priority,
  }))
}

/**
 * Formats non-functional requirements. Never fabricates target or tolerance.
 */
export function formatNonFunctionalRequirements(
  items?: readonly NonFunctionalRequirement[]
): readonly FormattedNonFunctionalItem[] {
  if (!items || items.length === 0) return []
  return items.map((nfr, idx) => ({
    id: nfr.id || `NFN.${idx + 1}`,
    category: nfr.category.toUpperCase(),
    description: nfr.description,
    metric: nfr.metric || nfr.category,
    target: nfr.target || 'Not specified',
    tolerance: nfr.tolerance,
  }))
}

/**
 * Formats system constraints preserving category and rationale.
 */
export function formatConstraints(
  items?: readonly SystemConstraint[]
): readonly FormattedConstraintItem[] {
  if (!items || items.length === 0) return []
  return items.map((con, idx) => ({
    id: con.id || `CON.${idx + 1}`,
    category: (con.category || 'TECHNICAL').toUpperCase(),
    description: con.description,
    rationale: con.rationale,
  }))
}

/**
 * Formats architectural assumptions, visually marking every item as unconfirmed.
 */
export function formatAssumptions(
  items?: readonly AssumptionItem[],
  fallbackItems?: readonly AssumptionItem[]
): readonly FormattedAssumptionItem[] {
  const source = items && items.length > 0 ? items : fallbackItems ?? []
  if (source.length === 0) return []

  return source.map((item) => {
    if (isStructuredAssumption(item)) {
      return {
        id: item.id,
        category: item.category,
        description: item.description,
        impact: item.impact,
        validationApproach: item.validationApproach,
        isUnconfirmed: true,
      }
    }
    return {
      description: String(item),
      isUnconfirmed: true,
    }
  })
}

/**
 * Formats complete requirements model for presentation in the Requirements Panel.
 */
export function formatRequirementsModel(
  requirements: Requirements | null | undefined,
  fallbackAssumptions?: readonly AssumptionItem[]
): FormattedRequirements {
  if (!requirements) {
    return {
      systemName: 'System Architecture',
      description: undefined,
      scale: formatScaleParameters(undefined),
      functional: [],
      nonFunctional: [],
      constraints: [],
      assumptions: formatAssumptions(undefined, fallbackAssumptions),
      isAvailable: false,
    }
  }

  return {
    systemName: requirements.systemName || 'System Architecture',
    description: requirements.description,
    scale: formatScaleParameters(requirements.scale),
    functional: formatFunctionalRequirements(requirements.functionalRequirements),
    nonFunctional: formatNonFunctionalRequirements(requirements.nonFunctionalRequirements),
    constraints: formatConstraints(requirements.constraints),
    assumptions: formatAssumptions(requirements.assumptions, fallbackAssumptions),
    isAvailable: true,
  }
}
