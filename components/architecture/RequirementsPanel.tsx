'use client'

/**
 * Arca Requirements & Constraints Panel (Phase 1.3)
 *
 * Dedicated accessible workspace panel displaying synthesized architectural requirements:
 * - Scale parameters (DAU, Peak Throughput, Storage Growth) without fabrication
 * - Functional requirements with priorities
 * - Non-functional requirements with metric, target, and optional tolerance
 * - Engineering constraints with category and optional rationale
 * - Architectural assumptions visually distinguished as unconfirmed design hypotheses
 *
 * Matches the Google Stitch CAD/blueprint dark design language.
 */

import { useEffect, useState } from 'react'
import type {
  AssumptionItem,
  FunctionalRequirement,
  NonFunctionalRequirement,
  Requirements,
  ScaleParameters,
  StructuredAssumption,
  SystemConstraint,
} from '@/domain/requirements'

export interface RequirementsPanelProps {
  readonly requirements: Requirements | null
  readonly assumptions?: readonly (string | StructuredAssumption)[]
  readonly onClose: () => void
  readonly onSwitchToQa?: () => void
  readonly onSwitchToInspector?: () => void
  readonly hasSelectedComponent?: boolean
}

function isStructuredAssumption(item: AssumptionItem): item is StructuredAssumption {
  return typeof item === 'object' && item !== null && 'description' in item
}

export function RequirementsPanel({
  requirements,
  assumptions: fallbackAssumptions,
  onClose,
  onSwitchToQa,
  onSwitchToInspector,
  hasSelectedComponent = false,
}: RequirementsPanelProps) {
  const [isMobileMinimized, setIsMobileMinimized] = useState(false)

  // Listen for Escape key to close panel
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // Consolidated assumptions: prioritize requirements.assumptions, fall back to architecture.assumptions
  const rawAssumptions: readonly (string | StructuredAssumption)[] =
    requirements && requirements.assumptions && requirements.assumptions.length > 0
      ? requirements.assumptions
      : fallbackAssumptions ?? []

  const scale: ScaleParameters | undefined = requirements?.scale
  const hasScale = Boolean(
    scale &&
      (scale.dailyActiveUsers !== undefined ||
        scale.peakThroughput !== undefined ||
        scale.storageGrowth !== undefined)
  )

  const functionalList: readonly FunctionalRequirement[] =
    requirements?.functionalRequirements ?? []
  const nonFunctionalList: readonly NonFunctionalRequirement[] =
    requirements?.nonFunctionalRequirements ?? []
  const constraintsList: readonly SystemConstraint[] = requirements?.constraints ?? []

  // Minimized mobile dock bar
  if (isMobileMinimized) {
    return (
      <div
        data-testid="requirements-dock"
        className="absolute bottom-0 left-0 right-0 z-30 h-12 bg-surface-container border-t border-outline-variant flex items-center justify-between px-3 shadow-2xl lg:hidden select-none"
      >
        <div
          className="flex items-center gap-2 min-w-0 cursor-pointer flex-1 mr-2"
          onClick={() => setIsMobileMinimized(false)}
        >
          <span className="font-label-sm text-[9px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [REQ]
          </span>
          <span className="font-display text-[12px] text-on-surface font-semibold truncate">
            {requirements?.systemName ?? 'Requirements & Constraints'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsMobileMinimized(false)}
            className="px-2 py-1 bg-primary-container text-on-primary-container font-label-sm text-[10px] uppercase font-bold tracking-wider hover:bg-primary transition-colors flex items-center gap-0.5"
            title="Expand requirements panel"
          >
            <span>DETAILS</span>
            <span className="text-[12px] leading-none">▲</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-secondary hover:text-on-surface font-label-sm text-xs cursor-pointer p-1 transition-colors"
            title="Close requirements panel"
            aria-label="Close requirements panel"
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside
      data-testid="requirements-panel"
      role="region"
      aria-label="Requirements & Constraints Panel"
      className="absolute bottom-0 left-0 right-0 z-30 max-h-[65dvh] sm:max-h-full sm:top-0 sm:bottom-0 sm:left-auto sm:right-0 sm:w-80 md:w-96 sm:border-l sm:border-t-0 border-t border-outline-variant bg-surface-container-low flex flex-col shadow-2xl lg:shadow-none lg:static lg:h-full lg:w-96 lg:border-l lg:border-t-0 lg:shrink-0 select-text overflow-hidden"
    >
      {/* Top Header & Switcher */}
      <div className="px-3 sm:px-4 py-2 sm:py-2.5 border-b border-outline-variant flex items-center justify-between bg-surface-container sticky top-0 z-30 shrink-0 select-none">
        <div className="flex items-center gap-1.5 min-w-0">
          {hasSelectedComponent && onSwitchToInspector && (
            <button
              type="button"
              onClick={onSwitchToInspector}
              className="px-2 py-0.5 font-label-sm text-[9px] uppercase tracking-wider text-secondary hover:text-on-surface border border-outline-variant hover:border-outline bg-surface transition-colors shrink-0"
              title="Switch to component inspector"
            >
              INSPECTOR
            </button>
          )}
          {onSwitchToQa && (
            <button
              type="button"
              onClick={onSwitchToQa}
              className="px-2 py-0.5 font-label-sm text-[9px] uppercase tracking-wider text-secondary hover:text-on-surface border border-outline-variant hover:border-outline bg-surface transition-colors shrink-0"
              title="Switch to Architecture Q&A"
            >
              Q&A
            </button>
          )}
          <span className="font-label-sm text-[9px] sm:text-[10px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [REQ]
          </span>
          <span className="font-display text-[11px] sm:text-[12px] text-on-surface font-semibold truncate">
            REQUIREMENTS & CONSTRAINTS
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsMobileMinimized(true)}
            className="lg:hidden text-secondary hover:text-primary font-label-sm text-[10px] uppercase tracking-wider px-1.5 py-0.5 border border-outline-variant bg-surface flex items-center gap-0.5 transition-colors"
            title="Minimize to view diagram"
          >
            <span>DIAGRAM</span>
            <span className="text-[10px] leading-none">▼</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-secondary hover:text-on-surface font-label-sm text-xs cursor-pointer p-1 transition-colors"
            title="Close requirements panel"
            aria-label="Close requirements panel"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Main Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-5 text-on-surface">
        {/* System Summary Header */}
        {requirements ? (
          <div className="pb-3 border-b border-outline-variant/60">
            <span className="font-label-sm text-[10px] text-primary tracking-widest uppercase block mb-1">
              [ SPEC.SUMMARY // {requirements.systemName || 'ARCHITECTURE'} ]
            </span>
            <h2 className="font-display text-headline-sm sm:text-headline-md text-on-surface font-semibold leading-tight mb-1.5">
              {requirements.systemName || 'System Architecture'}
            </h2>
            {requirements.description && (
              <p className="font-body-sm text-[12px] text-secondary leading-relaxed">
                {requirements.description}
              </p>
            )}
          </div>
        ) : (
          <div
            data-testid="requirements-unavailable-empty-state"
            className="p-6 text-center border border-outline-variant/60 bg-surface-container/40 my-4"
          >
            <span className="font-label-sm text-[10px] text-outline uppercase block mb-2">
              [ REQ.SPEC // EMPTY ]
            </span>
            <h3 className="font-headline-sm text-on-surface font-display mb-2">
              No Requirements Loaded
            </h3>
            <p className="font-body-sm text-secondary text-[12px]">
              No structured requirements are associated with this architecture.
            </p>
          </div>
        )}

        {requirements && (
          <>
            {/* ============================================================== */}
            {/* SECTION A: SCALE PARAMETERS                                     */}
            {/* ============================================================== */}
            <section
              data-testid="requirements-section-scale"
              aria-labelledby="heading-scale"
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-outline-variant/40 pb-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="font-label-sm text-[10px] text-primary font-bold tracking-wider uppercase">
                    [A. SCALE PARAMETERS]
                  </span>
                </div>
                <span className="font-label-sm text-[9px] text-outline font-mono">
                  {hasScale ? 'CONFIGURED' : 'UNCOMMITTED'}
                </span>
              </div>

              {hasScale && scale ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {/* Daily Active Users (DAU) */}
                  <div
                    data-testid="scale-param-dau"
                    className="p-2.5 bg-surface-container border border-outline-variant/60 flex flex-col justify-between"
                  >
                    <span className="font-label-sm text-[9px] text-outline uppercase tracking-wider mb-1">
                      DAILY ACTIVE USERS (DAU)
                    </span>
                    <span className="font-mono text-sm sm:text-base font-semibold text-primary truncate">
                      {scale.dailyActiveUsers !== undefined ? String(scale.dailyActiveUsers) : 'Not specified'}
                    </span>
                  </div>

                  {/* Peak Throughput */}
                  <div
                    data-testid="scale-param-throughput"
                    className="p-2.5 bg-surface-container border border-outline-variant/60 flex flex-col justify-between"
                  >
                    <span className="font-label-sm text-[9px] text-outline uppercase tracking-wider mb-1">
                      PEAK THROUGHPUT
                    </span>
                    <span className="font-mono text-sm sm:text-base font-semibold text-primary truncate">
                      {scale.peakThroughput !== undefined ? String(scale.peakThroughput) : 'Not specified'}
                    </span>
                  </div>

                  {/* Storage Growth */}
                  <div
                    data-testid="scale-param-storage"
                    className="p-2.5 bg-surface-container border border-outline-variant/60 flex flex-col justify-between"
                  >
                    <span className="font-label-sm text-[9px] text-outline uppercase tracking-wider mb-1">
                      STORAGE GROWTH
                    </span>
                    <span className="font-mono text-sm sm:text-base font-semibold text-primary truncate">
                      {scale.storageGrowth !== undefined ? scale.storageGrowth : 'Not specified'}
                    </span>
                  </div>
                </div>
              ) : (
                <div
                  data-testid="scale-empty-state"
                  className="p-3 bg-surface-container/60 border border-outline-variant/60 text-secondary font-body-sm text-[11px]"
                >
                  <span className="font-label-sm text-[10px] text-outline uppercase block mb-1">
                    [ SCALE // NOT SPECIFIED ]
                  </span>
                  No scale parameters specified for this architecture.
                </div>
              )}
            </section>

            {/* ============================================================== */}
            {/* SECTION B: FUNCTIONAL REQUIREMENTS                             */}
            {/* ============================================================== */}
            <section
              data-testid="requirements-section-functional"
              aria-labelledby="heading-functional"
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-outline-variant/40 pb-1.5">
                <span className="font-label-sm text-[10px] text-primary font-bold tracking-wider uppercase">
                  [B. FUNCTIONAL REQUIREMENTS]
                </span>
                <span className="font-label-sm text-[9px] text-outline font-mono">
                  {functionalList.length} {functionalList.length === 1 ? 'ITEM' : 'ITEMS'}
                </span>
              </div>

              {functionalList.length > 0 ? (
                <ul className="space-y-2">
                  {functionalList.map((req, idx) => (
                    <li
                      key={req.id || idx}
                      data-testid={`functional-req-item-${idx}`}
                      className="p-2.5 bg-surface-container border border-outline-variant/60 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-label-sm text-[10px] text-outline font-mono">
                          [{req.id || `FN.${idx + 1}`}]
                        </span>
                        {req.priority && (
                          <span
                            data-testid={`functional-req-priority-${idx}`}
                            className="font-label-sm text-[9px] uppercase tracking-wider px-1.5 py-0.2 border border-primary/40 bg-primary/10 text-primary font-bold"
                          >
                            {req.priority}
                          </span>
                        )}
                      </div>
                      <p className="font-body-sm text-[12px] text-on-surface/90 leading-relaxed">
                        {req.description}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <div
                  data-testid="functional-empty-state"
                  className="p-3 bg-surface-container/60 border border-outline-variant/60 text-secondary font-body-sm text-[11px]"
                >
                  No functional requirements recorded.
                </div>
              )}
            </section>

            {/* ============================================================== */}
            {/* SECTION C: NON-FUNCTIONAL REQUIREMENTS                         */}
            {/* ============================================================== */}
            <section
              data-testid="requirements-section-non-functional"
              aria-labelledby="heading-non-functional"
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-outline-variant/40 pb-1.5">
                <span className="font-label-sm text-[10px] text-primary font-bold tracking-wider uppercase">
                  [C. NON-FUNCTIONAL REQUIREMENTS]
                </span>
                <span className="font-label-sm text-[9px] text-outline font-mono">
                  {nonFunctionalList.length} {nonFunctionalList.length === 1 ? 'ITEM' : 'ITEMS'}
                </span>
              </div>

              {nonFunctionalList.length > 0 ? (
                <ul className="space-y-2">
                  {nonFunctionalList.map((nfr, idx) => (
                    <li
                      key={nfr.id || idx}
                      data-testid={`non-functional-req-item-${idx}`}
                      className="p-2.5 bg-surface-container border border-outline-variant/60 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-label-sm text-[10px] uppercase font-bold text-primary px-1.5 py-0.2 border border-primary/30 bg-primary/10">
                          {nfr.category}
                        </span>
                        <span className="font-label-sm text-[10px] text-outline font-mono">
                          [{nfr.id || `NFN.${idx + 1}`}]
                        </span>
                      </div>

                      <p className="font-body-sm text-[12px] text-on-surface/90 leading-relaxed">
                        {nfr.description}
                      </p>

                      <div className="pt-1.5 border-t border-outline-variant/40 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-label-sm">
                        {/* Metric */}
                        <div className="flex items-center gap-1 text-secondary">
                          <span className="text-outline uppercase text-[10px]">METRIC:</span>
                          <span className="font-mono text-on-surface">
                            {nfr.metric || nfr.category}
                          </span>
                        </div>

                        {/* Target */}
                        {nfr.target ? (
                          <div className="flex items-center gap-1 text-secondary">
                            <span className="text-outline uppercase text-[10px]">TARGET:</span>
                            <span className="font-mono text-primary font-semibold">
                              {nfr.target}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1 text-secondary">
                            <span className="text-outline uppercase text-[10px]">TARGET:</span>
                            <span className="font-mono text-outline">Not specified</span>
                          </div>
                        )}

                        {/* Optional Tolerance */}
                        {nfr.tolerance && (
                          <div
                            data-testid={`non-functional-req-tolerance-${idx}`}
                            className="flex items-center gap-1 text-secondary"
                          >
                            <span className="text-outline uppercase text-[10px]">TOLERANCE:</span>
                            <span className="font-mono text-on-surface">{nfr.tolerance}</span>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <div
                  data-testid="non-functional-empty-state"
                  className="p-3 bg-surface-container/60 border border-outline-variant/60 text-secondary font-body-sm text-[11px]"
                >
                  No non-functional requirements recorded.
                </div>
              )}
            </section>

            {/* ============================================================== */}
            {/* SECTION D: CONSTRAINTS                                         */}
            {/* ============================================================== */}
            <section
              data-testid="requirements-section-constraints"
              aria-labelledby="heading-constraints"
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-outline-variant/40 pb-1.5">
                <span className="font-label-sm text-[10px] text-primary font-bold tracking-wider uppercase">
                  [D. ENGINEERING CONSTRAINTS]
                </span>
                <span className="font-label-sm text-[9px] text-outline font-mono">
                  {constraintsList.length} {constraintsList.length === 1 ? 'ITEM' : 'ITEMS'}
                </span>
              </div>

              {constraintsList.length > 0 ? (
                <ul className="space-y-2">
                  {constraintsList.map((con, idx) => (
                    <li
                      key={con.id || idx}
                      data-testid={`constraint-item-${idx}`}
                      className="p-2.5 bg-surface-container border border-outline-variant/60 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-label-sm text-[10px] uppercase font-bold text-outline-variant text-on-surface px-1.5 py-0.2 border border-outline-variant bg-surface">
                          {con.category || 'TECHNICAL'}
                        </span>
                        <span className="font-label-sm text-[10px] text-outline font-mono">
                          [{con.id || `CON.${idx + 1}`}]
                        </span>
                      </div>

                      <p className="font-body-sm text-[12px] text-on-surface/90 leading-relaxed">
                        {con.description}
                      </p>

                      {con.rationale && (
                        <div
                          data-testid={`constraint-rationale-${idx}`}
                          className="pt-1.5 border-t border-outline-variant/40 text-[11px] font-body-sm text-secondary"
                        >
                          <span className="font-label-sm text-[9px] text-outline uppercase block mb-0.5">
                            RATIONALE:
                          </span>
                          <span>{con.rationale}</span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <div
                  data-testid="constraints-empty-state"
                  className="p-3 bg-surface-container/60 border border-outline-variant/60 text-secondary font-body-sm text-[11px]"
                >
                  No engineering constraints defined.
                </div>
              )}
            </section>

            {/* ============================================================== */}
            {/* SECTION E: ASSUMPTIONS                                         */}
            {/* Visually distinguished with dashed borders and warning accents */}
            {/* to guarantee user clarity on unconfirmed design assumptions.   */}
            {/* ============================================================== */}
            <section
              data-testid="requirements-section-assumptions"
              aria-labelledby="heading-assumptions"
              className="space-y-2.5"
            >
              <div className="flex items-center justify-between border-b border-primary/40 pb-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="font-label-sm text-[10px] text-primary font-bold tracking-wider uppercase">
                    [E. FOUNDATIONAL ASSUMPTIONS]
                  </span>
                  <span className="font-label-sm text-[9px] px-1 py-0.2 border border-primary/30 bg-primary/10 text-primary font-mono uppercase">
                    UNCONFIRMED
                  </span>
                </div>
                <span className="font-label-sm text-[9px] text-outline font-mono">
                  {rawAssumptions.length} {rawAssumptions.length === 1 ? 'ITEM' : 'ITEMS'}
                </span>
              </div>

              <div className="text-[11px] font-body-sm text-secondary bg-surface-container/40 p-2 border border-dashed border-outline-variant/60">
                <span className="font-label-sm text-[9px] text-primary font-semibold uppercase block mb-0.5">
                  DESIGN BOUNDARY NOTICE
                </span>
                The following hypotheses are unconfirmed architectural assumptions. They should be verified during implementation.
              </div>

              {rawAssumptions.length > 0 ? (
                <ul className="space-y-2">
                  {rawAssumptions.map((item, idx) => {
                    const isObj = isStructuredAssumption(item)
                    const desc = isObj ? item.description : String(item)
                    const category = isObj ? item.category : undefined
                    const impact = isObj ? item.impact : undefined
                    const validationApproach = isObj ? item.validationApproach : undefined

                    return (
                      <li
                        key={idx}
                        data-testid={`assumption-item-${idx}`}
                        className="p-2.5 bg-surface-container border border-dashed border-primary/40 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-label-sm text-[9px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.2 border border-primary/30 bg-primary/10">
                            {category ? `[${category}]` : '[UNCONFIRMED ASSUMPTION]'}
                          </span>
                          <span className="font-label-sm text-[9px] text-outline font-mono">
                            ASM.{idx + 1}
                          </span>
                        </div>

                        <p className="font-body-sm text-[12px] text-on-surface/90 leading-relaxed">
                          {desc}
                        </p>

                        {(impact || validationApproach) && (
                          <div className="pt-1.5 border-t border-outline-variant/40 space-y-1 text-[11px] font-body-sm">
                            {impact && (
                              <div
                                data-testid={`assumption-impact-${idx}`}
                                className="flex items-start gap-1 text-secondary"
                              >
                                <span className="font-label-sm text-[9px] text-outline uppercase shrink-0">
                                  IMPACT:
                                </span>
                                <span>{impact}</span>
                              </div>
                            )}
                            {validationApproach && (
                              <div
                                data-testid={`assumption-validation-${idx}`}
                                className="flex items-start gap-1 text-secondary"
                              >
                                <span className="font-label-sm text-[9px] text-outline uppercase shrink-0">
                                  VALIDATION:
                                </span>
                                <span>{validationApproach}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div
                  data-testid="assumptions-empty-state"
                  className="p-3 bg-surface-container/60 border border-outline-variant/60 text-secondary font-body-sm text-[11px]"
                >
                  No architectural assumptions declared.
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
