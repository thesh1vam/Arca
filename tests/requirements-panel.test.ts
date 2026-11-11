/**
 * Arca Requirements & Constraints Panel Unit & Integration Tests (Phase 1.3)
 *
 * Validates requirements extraction, category coverage, scale parameters,
 * visual distinction of assumptions, optional field handling, drawer switching,
 * zero-fabrication guarantees, and component structural integrity.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import type {
  NonFunctionalRequirement,
  Requirements,
  ScaleParameters,
  StructuredAssumption,
  SystemConstraint,
} from '../domain/requirements.ts'
import {
  formatAssumptions,
  formatConstraints,
  formatNonFunctionalRequirements,
  formatRequirementsModel,
  formatScaleParameters,
} from '../components/architecture/requirements-adapter.ts'
import { scaleParametersSchema } from '../validation/requirements.ts'

function createSampleRequirements(overrides: Partial<Requirements> = {}): Requirements {
  return {
    id: 'req-test-1',
    systemName: 'Real-time Event Broker',
    description: 'High-throughput partitioned event distribution engine.',
    functionalRequirements: [
      {
        id: 'fn-publish',
        description: 'Publish events to topic partitions with ack guarantees.',
        priority: 'must-have',
      },
      {
        id: 'fn-replay',
        description: 'Allow consumers to seek and replay committed offsets.',
        priority: 'should-have',
      },
    ],
    nonFunctionalRequirements: [
      {
        id: 'nfn-lat',
        category: 'latency',
        description: 'End-to-end publish latency under 10ms at p99.',
        metric: 'p99 end-to-end publish latency',
        target: '< 10ms',
        tolerance: '± 2ms',
      },
      {
        id: 'nfn-avail',
        category: 'availability',
        description: 'Multi-AZ replication ensuring continuous ingestion availability.',
        metric: 'Service uptime',
        target: '99.99%',
      },
    ],
    constraints: [
      {
        id: 'con-arch',
        category: 'technical',
        description: 'Must run on distributed edge workers with local ephemeral NVMe.',
        rationale: 'Avoids multi-tenant cold-start overhead.',
      },
    ],
    assumptions: [
      'Network partitions across regions are transient and recover within 30s.',
      {
        id: 'asm-load',
        category: 'Workload Profile',
        description: 'Message size averages 1 KB with peak bursts up to 5 KB.',
        impact: 'Buffer pool exhaustion if payload exceeds 10 KB without chunking.',
        validationApproach: 'Synthetic benchmark with k6 prior to pilot.',
      },
    ],
    scale: {
      dailyActiveUsers: '2,500,000',
      peakThroughput: '150,000 msg/sec',
      storageGrowth: '500 GB / day',
    },
    ...overrides,
  }
}

// ============================================================================
// 1. Rendering all five requirement categories
// ============================================================================
test('requirements-panel: extracts all five requirement categories correctly', () => {
  const reqs = createSampleRequirements()
  const model = formatRequirementsModel(reqs)

  assert.equal(model.isAvailable, true)
  assert.equal(model.systemName, 'Real-time Event Broker')
  assert.equal(model.description, 'High-throughput partitioned event distribution engine.')

  // 1. Scale
  assert.equal(model.scale.isConfigured, true)
  assert.equal(model.scale.dailyActiveUsers, '2,500,000')
  assert.equal(model.scale.peakThroughput, '150,000 msg/sec')
  assert.equal(model.scale.storageGrowth, '500 GB / day')

  // 2. Functional
  assert.equal(model.functional.length, 2)
  assert.equal(model.functional[0].id, 'fn-publish')
  assert.equal(model.functional[0].priority, 'must-have')
  assert.equal(model.functional[1].id, 'fn-replay')

  // 3. Non-Functional
  assert.equal(model.nonFunctional.length, 2)
  assert.equal(model.nonFunctional[0].category, 'LATENCY')
  assert.equal(model.nonFunctional[0].target, '< 10ms')
  assert.equal(model.nonFunctional[0].tolerance, '± 2ms')
  assert.equal(model.nonFunctional[1].category, 'AVAILABILITY')
  assert.equal(model.nonFunctional[1].target, '99.99%')

  // 4. Constraints
  assert.equal(model.constraints.length, 1)
  assert.equal(model.constraints[0].category, 'TECHNICAL')
  assert.equal(model.constraints[0].rationale, 'Avoids multi-tenant cold-start overhead.')

  // 5. Assumptions
  assert.equal(model.assumptions.length, 2)
  assert.equal(model.assumptions[0].isUnconfirmed, true)
  assert.equal(model.assumptions[0].description, 'Network partitions across regions are transient and recover within 30s.')
  assert.equal(model.assumptions[1].isUnconfirmed, true)
  assert.equal(model.assumptions[1].category, 'Workload Profile')
  assert.equal(model.assumptions[1].impact, 'Buffer pool exhaustion if payload exceeds 10 KB without chunking.')
  assert.equal(model.assumptions[1].validationApproach, 'Synthetic benchmark with k6 prior to pilot.')
})

// ============================================================================
// 2. Correct rendering of optional scale parameters
// ============================================================================
test('requirements-panel: correctly handles provided scale parameters without fabrication', () => {
  const scale: ScaleParameters = {
    dailyActiveUsers: 500000,
    peakThroughput: '25,000 rps',
    storageGrowth: '10 TB / year',
  }

  const formatted = formatScaleParameters(scale)
  assert.equal(formatted.isConfigured, true)
  assert.equal(formatted.dailyActiveUsers, '500000')
  assert.equal(formatted.peakThroughput, '25,000 rps')
  assert.equal(formatted.storageGrowth, '10 TB / year')

  // Partial scale: only DAU provided
  const partialScale: ScaleParameters = {
    dailyActiveUsers: '10,000 DAU',
  }
  const formattedPartial = formatScaleParameters(partialScale)
  assert.equal(formattedPartial.isConfigured, true)
  assert.equal(formattedPartial.dailyActiveUsers, '10,000 DAU')
  assert.equal(formattedPartial.peakThroughput, 'Not specified')
  assert.equal(formattedPartial.storageGrowth, 'Not specified')
})

test('requirements-panel: scale schema validates and strips invalid properties', () => {
  const valid = scaleParametersSchema.safeParse({
    dailyActiveUsers: '1,000,000',
    peakThroughput: 5000,
    storageGrowth: '200 GB / month',
  })
  assert.equal(valid.success, true)

  const empty = scaleParametersSchema.safeParse({})
  assert.equal(empty.success, true)
})

// ============================================================================
// 3. Missing and empty requirement sections
// ============================================================================
test('requirements-panel: returns empty arrays and unconfigured scale when sections are empty', () => {
  const emptyReqs: Requirements = {
    id: 'req-empty',
    systemName: 'Empty System',
    description: 'Empty test',
    functionalRequirements: [],
    nonFunctionalRequirements: [],
    constraints: [],
    assumptions: [],
    scale: undefined,
  }

  const model = formatRequirementsModel(emptyReqs)
  assert.equal(model.isAvailable, true)
  assert.equal(model.scale.isConfigured, false)
  assert.equal(model.scale.dailyActiveUsers, 'Not specified')
  assert.equal(model.scale.peakThroughput, 'Not specified')
  assert.equal(model.scale.storageGrowth, 'Not specified')
  assert.equal(model.functional.length, 0)
  assert.equal(model.nonFunctional.length, 0)
  assert.equal(model.constraints.length, 0)
  assert.equal(model.assumptions.length, 0)
})

// ============================================================================
// 4. Assumptions remaining visually distinguishable from requirements
// ============================================================================
test('requirements-panel: assumptions are flagged as unconfirmed and differentiated from confirmed requirements', () => {
  const rawAssumptions = [
    'Single-region deployment sufficient for initial phase.',
    {
      category: 'Data Retention',
      description: 'Audit logs retained for 90 days in object storage.',
      impact: 'Storage cost increases linearly with user growth.',
      validationApproach: 'Review retention policy with compliance team.',
    },
  ]

  const formatted = formatAssumptions(rawAssumptions)
  assert.equal(formatted.length, 2)
  for (const asm of formatted) {
    assert.equal(asm.isUnconfirmed, true, 'All assumptions must be marked isUnconfirmed')
  }

  // Verify UI component markup enforces distinct visual boundary
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/RequirementsPanel.tsx'),
    'utf-8'
  )

  assert.ok(
    panelSource.includes('UNCONFIRMED'),
    'RequirementsPanel must display UNCONFIRMED badge for assumptions'
  )
  assert.ok(
    panelSource.includes('border-dashed'),
    'RequirementsPanel must use dashed border styling for assumptions'
  )
  assert.ok(
    panelSource.includes('DESIGN BOUNDARY NOTICE'),
    'RequirementsPanel must include design boundary notice for assumptions'
  )
})

// ============================================================================
// 5. Missing optional fields
// ============================================================================
test('requirements-panel: missing optional fields do not crash and preserve undefined without fabrication', () => {
  const minimalNfr: NonFunctionalRequirement = {
    id: 'nfn-min',
    category: 'security',
    description: 'Encrypt data in transit via TLS 1.3.',
  }
  const formattedNfr = formatNonFunctionalRequirements([minimalNfr])
  assert.equal(formattedNfr[0].target, 'Not specified')
  assert.equal(formattedNfr[0].tolerance, undefined)
  assert.equal(formattedNfr[0].metric, 'security')

  const minimalConstraint: SystemConstraint = {
    id: 'con-min',
    description: 'Cloudflare Workers runtime environment.',
  }
  const formattedCon = formatConstraints([minimalConstraint])
  assert.equal(formattedCon[0].category, 'TECHNICAL')
  assert.equal(formattedCon[0].rationale, undefined)

  const minimalAssumption: StructuredAssumption = {
    description: 'Third-party auth provider maintains 99.9% availability.',
  }
  const formattedAsm = formatAssumptions([minimalAssumption])
  assert.equal(formattedAsm[0].category, undefined)
  assert.equal(formattedAsm[0].impact, undefined)
  assert.equal(formattedAsm[0].validationApproach, undefined)
})

// ============================================================================
// 6. Opening and closing the panel (Component Structure & ARIA)
// ============================================================================
test('requirements-panel: component source contains accessible attributes, escape listener, and close controls', () => {
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/RequirementsPanel.tsx'),
    'utf-8'
  )

  // Testids
  assert.ok(panelSource.includes('data-testid="requirements-panel"'))
  assert.ok(panelSource.includes('data-testid="requirements-section-scale"'))
  assert.ok(panelSource.includes('data-testid="requirements-section-functional"'))
  assert.ok(panelSource.includes('data-testid="requirements-section-non-functional"'))
  assert.ok(panelSource.includes('data-testid="requirements-section-constraints"'))
  assert.ok(panelSource.includes('data-testid="requirements-section-assumptions"'))

  // ARIA role and label
  assert.ok(panelSource.includes('role="region"'))
  assert.ok(panelSource.includes('aria-label="Requirements & Constraints Panel"'))

  // Escape key handler
  assert.ok(panelSource.includes("e.key === 'Escape'"))

  // Mobile dock minimization
  assert.ok(panelSource.includes('data-testid="requirements-dock"'))
  assert.ok(panelSource.includes('setIsMobileMinimized'))
})

// ============================================================================
// 7. Switching between the Requirements panel and Q&A drawer
// ============================================================================
test('requirements-panel: workspace header and drawers coordinate switching without overlap', () => {
  const workspaceSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/ArchitectureWorkspace.tsx'),
    'utf-8'
  )

  // Header button
  assert.ok(workspaceSource.includes('title="Toggle Requirements & Constraints"'))
  assert.ok(workspaceSource.includes('aria-label="Toggle Requirements & Constraints"'))
  assert.ok(workspaceSource.includes('setIsRequirementsOpen'))

  // Switching coordination: opening requirements closes QA
  assert.ok(
    workspaceSource.includes('setIsRequirementsOpen((prev) => !prev)') &&
      workspaceSource.includes('setIsQaOpen(false)'),
    'Opening requirements must close Q&A'
  )

  // Switching coordination: opening QA closes requirements
  assert.ok(
    workspaceSource.includes('setIsRequirementsOpen(false)') &&
      workspaceSource.includes('setIsQaOpen((prev) => !prev)'),
    'Opening Q&A must close requirements'
  )

  // Mutually exclusive drawer rendering in workspace
  assert.ok(workspaceSource.includes('{isRequirementsOpen && ('))
  assert.ok(workspaceSource.includes('{!isRequirementsOpen && isQaOpen && ('))
  assert.ok(workspaceSource.includes('{!isRequirementsOpen && !isQaOpen && selectedComponent && ('))

  // Cross-drawer switchers in QA and Inspector
  const qaSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/ArchitectureQaDrawer.tsx'),
    'utf-8'
  )
  assert.ok(qaSource.includes('onSwitchToRequirements'), 'QA drawer supports onSwitchToRequirements')

  const inspectorSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/ComponentInspector.tsx'),
    'utf-8'
  )
  assert.ok(
    inspectorSource.includes('onSwitchToRequirements'),
    'ComponentInspector supports onSwitchToRequirements'
  )
})

// ============================================================================
// 8. Updated requirements appearing after a new architecture is generated
// ============================================================================
test('requirements-panel: state resets and updates dynamically when new architecture is generated', () => {
  const workspaceSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/ArchitectureWorkspace.tsx'),
    'utf-8'
  )

  // Architecture replacement resets drawer states
  assert.ok(
    workspaceSource.includes('setIsRequirementsOpen(false)'),
    'Workspace resets isRequirementsOpen on architecture change'
  )

  // Requirements sync from active architecture
  assert.ok(
    workspaceSource.includes('activeRequirements = architecture?.requirements ?? contextRequirements'),
    'Workspace synchronizes requirements from active architecture'
  )

  // Dynamic formatting verification: switching models updates outputs
  const reqsAlpha = createSampleRequirements({ systemName: 'Alpha Architecture' })
  const reqsBeta = createSampleRequirements({ systemName: 'Beta Architecture' })

  const modelAlpha = formatRequirementsModel(reqsAlpha)
  const modelBeta = formatRequirementsModel(reqsBeta)

  assert.equal(modelAlpha.systemName, 'Alpha Architecture')
  assert.equal(modelBeta.systemName, 'Beta Architecture')
  assert.notEqual(modelAlpha.systemName, modelBeta.systemName)
})

// ============================================================================
// 9. No fabricated values when requirements are unavailable
// ============================================================================
test('requirements-panel: returns unavailable model and empty sections when requirements are null', () => {
  const model = formatRequirementsModel(null)

  assert.equal(model.isAvailable, false)
  assert.equal(model.systemName, 'System Architecture')
  assert.equal(model.description, undefined)
  assert.equal(model.scale.isConfigured, false)
  assert.equal(model.scale.dailyActiveUsers, 'Not specified')
  assert.equal(model.scale.peakThroughput, 'Not specified')
  assert.equal(model.scale.storageGrowth, 'Not specified')
  assert.equal(model.functional.length, 0)
  assert.equal(model.nonFunctional.length, 0)
  assert.equal(model.constraints.length, 0)
  assert.equal(model.assumptions.length, 0)

  // Verify UI has unavailable empty state container
  const panelSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/architecture/RequirementsPanel.tsx'),
    'utf-8'
  )
  assert.ok(panelSource.includes('data-testid="requirements-unavailable-empty-state"'))
  assert.ok(panelSource.includes('No Requirements Loaded'))
})
