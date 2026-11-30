'use client'

/**
 * Arca Component Inspector Drawer (Phase 8)
 *
 * Dedicated inspection drawer presenting grounded architectural explanations,
 * authentic D1-backed citations, evaluated alternatives, and trade-off analyses
 * matching the Google Stitch aesthetic.
 */

import { useEffect, useRef, useState } from 'react'
import { parseApiResponse, isAbortError, getSafeErrorMessage } from '@/utils/api-client'
import { useUiState } from '@/state'
import type {
  ComponentExplanationFocus,
  ExplainComponentResponse,
} from '@/contracts/explain'
import type { Architecture, ArchitectureComponent } from '@/domain/architecture'
import type { Citation } from '@/domain/citation'
import { sanitizeCitationUrl } from '@/utils/url'

function getCanonicalUrl(cite: Citation): string | undefined {
  const url = cite.metadata?.canonicalUrl ?? cite.metadata?.canonical_url
  return sanitizeCitationUrl(url)
}

function getLicensingTier(cite: Citation): string | undefined {
  const tier = cite.metadata?.licensingTier ?? cite.metadata?.licensing_tier
  return typeof tier === 'string' && tier.length > 0 ? tier : undefined
}

function getProvenance(cite: Citation): string {
  const prov = cite.metadata?.provenance
  if (typeof prov === 'string' && prov.length > 0) {
    return prov
  }
  return 'architecture'
}

function renderFormattedText(text: string, citations?: readonly Citation[]) {
  const parts = text.split(/(\[CITE:[^\]]+\])/g)
  return parts.map((part, index) => {
    const match = part.match(/^\[CITE:([^\]]+)\]$/)
    if (!match) {
      return part
    }
    const citeId = match[1]?.trim() ?? ''
    const cite = citations?.find((c) => c.id === citeId || c.chunkId === citeId)
    const label = cite ? (cite.chunkId ? `CITE:${cite.chunkId.slice(0, 16)}...` : `CITE:${cite.id}`) : `CITE:${citeId}`
    const tooltip = cite
      ? `Source: "${cite.sourceTitle}" (${cite.author || 'Authoritative Source'})${cite.section ? ` § ${cite.section}` : ''}`
      : `Citation ID: ${citeId}`

    return (
      <span
        key={index}
        title={tooltip}
        className="inline-flex items-center px-1.5 py-0.2 mx-0.5 text-[9px] font-mono font-medium text-primary bg-primary/10 border border-primary/30 rounded-none cursor-help select-none align-baseline"
      >
        [{label}]
      </span>
    )
  })
}

export interface ComponentInspectorProps {
  readonly component: ArchitectureComponent
  readonly architecture: Architecture
  readonly onClose: () => void
  readonly onSelectComponent: (componentId: string) => void
  readonly onSwitchToQa?: () => void
  readonly onSwitchToRequirements?: () => void
}

export function ComponentInspector({
  component,
  architecture,
  onClose,
  onSelectComponent,
  onSwitchToQa,
  onSwitchToRequirements,
}: ComponentInspectorProps) {
  const [focus, setFocus] = useState<ComponentExplanationFocus>('all')
  const [customQuery, setCustomQuery] = useState('')
  const [explanationData, setExplanationData] = useState<ExplainComponentResponse | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isMobileMinimized, setIsMobileMinimized] = useState(false)
  const abortControllerRef = useRef<AbortController | null>(null)
  const { goToSignIn } = useUiState()

  const [prevComponentId, setPrevComponentId] = useState(component.id)
  if (prevComponentId !== component.id) {
    setPrevComponentId(component.id)
    setExplanationData(null)
    setErrorMessage(null)
    setCustomQuery('')
    setIsLoading(false)
    setIsMobileMinimized(false)
  }

  // Abort any in-flight explanation requests when component changes or unmounts
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
    }
  }, [component.id])

  // Direct component citations from the active architecture model
  const componentCitations: readonly Citation[] = (architecture.citations ?? []).filter((cite) =>
    component.citationIds.includes(cite.id)
  )

  const handleFetchExplanation = async (
    overrideFocus?: ComponentExplanationFocus,
    forceDeep = true
  ) => {
    const targetComponentId = component.id
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller

    setIsLoading(true)
    setErrorMessage(null)

    const activeFocus = overrideFocus ?? focus
    const hasCustomQuery = Boolean(customQuery.trim())

    try {
      const res = await fetch('/api/component/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: controller.signal,
        body: JSON.stringify({
          componentId: targetComponentId,
          architecture,
          focus: activeFocus,
          query: customQuery.trim() || undefined,
          forceGeneration: forceDeep || hasCustomQuery,
        }),
      })

      const data = await parseApiResponse<ExplainComponentResponse>(
        res,
        'Failed to retrieve component explanation.'
      )

      // Discard late response if aborted or component selection changed
      if (controller.signal.aborted || component.id !== targetComponentId) {
        return
      }

      if (data.success && data.data) {
        if (data.data.componentId === targetComponentId) {
          setExplanationData(data.data)
        }
      } else {
        if (
          !data.success &&
          (data.error?.statusCode === 401 || data.error?.code === 'UNAUTHORIZED')
        ) {
          setErrorMessage(
            data.error.message || 'Authentication required. Please sign in with Google.'
          )
          goToSignIn()
          return
        }

        let error =
          !data.success && data.error?.message
            ? data.error.message
            : 'Failed to retrieve component explanation.'

        if (
          !data.success &&
          data.error?.retryAfterSeconds &&
          !error.includes(`Retry in ${data.error.retryAfterSeconds}s`)
        ) {
          error = `${error} (Retry in ${data.error.retryAfterSeconds}s)`
        }

        setErrorMessage(error)
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        component.id !== targetComponentId ||
        isAbortError(err)
      ) {
        return
      }
      setErrorMessage(
        getSafeErrorMessage(err, 'Network error during component explanation.')
      )
    } finally {
      if (!controller.signal.aborted && component.id === targetComponentId) {
        setIsLoading(false)
      }
    }
  }

  if (isMobileMinimized) {
    return (
      <div
        data-testid="selected-component-inspector-dock"
        className="absolute bottom-0 left-0 right-0 z-30 h-12 bg-surface-container border-t border-outline-variant flex items-center justify-between px-3 shadow-2xl lg:hidden select-none"
      >
        <div
          className="flex items-center gap-2 min-w-0 cursor-pointer flex-1 mr-2"
          onClick={() => setIsMobileMinimized(false)}
        >
          <span className="font-label-sm text-[9px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [{component.type}]
          </span>
          <span className="font-display text-[12px] text-on-surface font-semibold truncate">
            {component.name}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsMobileMinimized(false)}
            className="px-2 py-1 bg-primary-container text-on-primary-container font-label-sm text-[10px] uppercase font-bold tracking-wider hover:bg-primary transition-colors flex items-center gap-0.5"
            title="Expand inspector details"
          >
            <span>DETAILS</span>
            <span className="text-[12px] leading-none">▲</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-secondary hover:text-on-surface font-label-sm text-xs cursor-pointer p-1 transition-colors"
            title="Deselect component"
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside
      data-testid="selected-component-inspector"
      className="absolute bottom-0 left-0 right-0 z-30 max-h-[60dvh] sm:max-h-full sm:top-0 sm:bottom-0 sm:left-auto sm:right-0 sm:w-80 md:w-96 sm:border-l sm:border-t-0 border-t border-outline-variant bg-surface-container-low flex flex-col shadow-2xl lg:shadow-none lg:static lg:h-full lg:w-96 lg:border-l lg:border-t-0 lg:shrink-0 select-text overflow-hidden"
    >
      {/* Drawer Header Tray */}
      <div className="px-3 sm:px-4 py-2.5 sm:py-3 border-b border-outline-variant flex items-center justify-between bg-surface-container sticky top-0 z-30 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-label-sm text-[10px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [{component.type}]
          </span>
          <span className="font-label-sm text-[10px] text-outline font-mono truncate">
            {component.id}
          </span>
          {onSwitchToRequirements && (
            <button
              type="button"
              onClick={onSwitchToRequirements}
              className="px-1.5 py-0.5 font-label-sm text-[9px] uppercase tracking-wider text-secondary hover:text-on-surface border border-outline-variant hover:border-outline bg-surface transition-colors shrink-0 ml-1"
              title="Open Requirements & Constraints panel"
            >
              REQ
            </button>
          )}
          {onSwitchToQa && (
            <button
              type="button"
              onClick={onSwitchToQa}
              className="px-1.5 py-0.5 font-label-sm text-[9px] uppercase tracking-wider text-secondary hover:text-on-surface border border-outline-variant hover:border-outline bg-surface transition-colors shrink-0 ml-1"
              title="Open Q&A panel"
            >
              Q&A
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Mobile/Tablet Minimize to Canvas Button */}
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
            title="Close component inspector"
          >
            ✕
          </button>
        </div>
      </div>

      <div className="p-3 sm:p-4 space-y-4 sm:space-y-5 overflow-y-auto flex-1 min-h-0">
        {/* Component Title & Purpose */}
        <div>
          <h3 className="font-display text-headline-sm text-on-surface font-semibold mb-1">
            {component.name}
          </h3>
          <p className="font-body-sm text-secondary leading-relaxed">
            {component.description}
          </p>
        </div>

        {/* Core Architecture Rationale */}
        {component.rationale && (
          <div className="border-t border-outline-variant pt-3">
            <span className="font-label-sm text-[10px] text-primary tracking-wider uppercase block mb-1">
              ARCHITECTURAL RATIONALE
            </span>
            <p className="font-body-sm text-on-surface/90 text-[12px] leading-relaxed">
              {component.rationale}
            </p>
          </div>
        )}

        {/* Accepted Trade-offs */}
        {component.tradeOffs && component.tradeOffs.length > 0 && (
          <div className="border-t border-outline-variant pt-3">
            <span className="font-label-sm text-[10px] text-outline tracking-wider uppercase block mb-1.5">
              ACCEPTED TRADE-OFFS
            </span>
            <ul className="space-y-1">
              {component.tradeOffs.map((tradeOff, idx) => (
                <li
                  key={idx}
                  className="font-body-sm text-[11px] text-secondary flex items-start gap-1.5"
                >
                  <span className="text-outline-variant select-none">•</span>
                  <span>{tradeOff}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Evaluated Alternatives */}
        {component.alternatives && component.alternatives.length > 0 && (
          <div className="border-t border-outline-variant pt-3">
            <span className="font-label-sm text-[10px] text-outline tracking-wider uppercase block mb-1.5">
              EVALUATED ALTERNATIVES
            </span>
            <div className="space-y-2">
              {component.alternatives.map((alt, idx) => (
                <div key={idx} className="bg-surface-container p-2.5 border border-outline-variant/60">
                  <span className="font-label-sm text-[11px] text-on-surface font-medium block">
                    {alt.name}
                  </span>
                  {alt.rationale && (
                    <span className="font-body-sm text-[11px] text-secondary mt-0.5 block leading-normal">
                      {alt.rationale}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Authentic Citations Section */}
        <div className="border-t border-outline-variant pt-3">
          <div className="flex items-center justify-between mb-1">
            <span className="font-label-sm text-[10px] text-primary tracking-wider uppercase">
              GROUNDING EVIDENCE ({componentCitations.length})
            </span>
          </div>
          <p className="font-body-sm text-[10px] text-outline mb-2">
            Domain reference excerpts for this component topology. Sentence-level claim entailment is not independently verified.
          </p>

          {componentCitations.length > 0 ? (
            <div className="space-y-2">
              {componentCitations.map((cite) => {
                const licensingTier = getLicensingTier(cite)
                const canonicalUrl = getCanonicalUrl(cite)
                return (
                  <div
                    key={cite.id}
                    className="p-2.5 bg-surface-container border border-outline-variant text-[11px] space-y-1"
                  >
                    <div className="flex items-start justify-between gap-1">
                      <span className="font-label-sm text-on-surface font-medium leading-snug">
                        {cite.sourceTitle}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {getProvenance(cite) && (
                          <span
                            title={
                              getProvenance(cite) === 'freshly-retrieved'
                                ? 'Freshly retrieved during this deep analysis'
                                : 'Inherited from generated architecture snapshot'
                            }
                            className="text-[8px] uppercase tracking-wider px-1 py-0.2 bg-surface border border-outline-variant text-outline"
                          >
                            {getProvenance(cite) === 'freshly-retrieved' ? 'RETRIEVED' : 'ARCHITECTURE'}
                          </span>
                        )}
                        {licensingTier && (
                          <span className="text-[9px] uppercase px-1 py-0.2 bg-surface border border-outline-variant text-outline">
                            {licensingTier}
                          </span>
                        )}
                      </div>
                    </div>
                    {cite.author && (
                      <span className="font-body-sm text-secondary text-[10px] block">
                        Attribution: {cite.author}
                      </span>
                    )}
                    {cite.snippet && (
                      <blockquote className="border-l border-primary/40 pl-2 text-secondary text-[10px] italic leading-tight my-1">
                        "{cite.snippet}"
                      </blockquote>
                    )}
                    {canonicalUrl && (
                      <a
                        href={canonicalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-primary hover:underline text-[10px] flex items-center gap-1 font-label-sm tracking-wider uppercase mt-1 inline-flex"
                      >
                        <span>VIEW SOURCE</span>
                        <span>↗</span>
                      </a>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="font-body-sm text-[11px] text-outline italic">
              No direct literature citations linked to this component.
            </p>
          )}
        </div>

        {/* DEEP LITERATURE EXPLANATION (Phase 8 Deep Rationale) */}
        <div className="border-t border-outline-variant pt-4">
          <div className="flex items-center justify-between mb-2">
            <span className="font-label-sm text-[10px] text-primary tracking-wider uppercase flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 bg-primary-container inline-block"></span>
              DEEP ANALYSIS
            </span>
            <span className="font-label-sm text-[9px] text-outline">
              [ RAG + WORKERS AI ]
            </span>
          </div>

          {/* Focus Area Selector */}
          <div className="grid grid-cols-3 gap-1 mb-2.5">
            {(['all', 'trade-offs', 'alternatives', 'failure-modes', 'rationale', 'overview'] as const).map(
              (f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => {
                    setFocus(f)
                    handleFetchExplanation(f)
                  }}
                  className={`px-1.5 py-1 text-[9px] font-label-sm uppercase tracking-wider border transition-colors ${
                    focus === f
                      ? 'bg-primary text-on-primary border-primary font-bold'
                      : 'bg-surface-container border-outline-variant text-secondary hover:text-on-surface'
                  }`}
                >
                  {f}
                </button>
              )
            )}
          </div>

          {/* Specific Technical Query Input */}
          <div className="flex gap-1.5 mb-2.5">
            <input
              type="text"
              value={customQuery}
              onChange={(e) => setCustomQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleFetchExplanation()
                }
              }}
              placeholder="Ask specific technical question..."
              className="flex-1 bg-surface-container border border-outline-variant px-2 py-1 text-[11px] text-on-surface placeholder:text-outline font-body-sm focus:outline-none focus:border-primary"
            />
            <button
              type="button"
              disabled={isLoading}
              onClick={() => handleFetchExplanation()}
              className="bg-surface-container border border-outline-variant px-2 py-1 text-[10px] font-label-sm uppercase text-secondary hover:text-primary transition-colors disabled:opacity-50"
            >
              Ask
            </button>
          </div>

          {/* Action Button */}
          {!explanationData && !isLoading && (
            <button
              type="button"
              onClick={() => handleFetchExplanation()}
              className="w-full py-2 bg-primary-container text-on-primary-container font-label-sm text-[11px] font-bold uppercase tracking-wider hover:bg-primary transition-colors border border-primary/50"
            >
              Analyze Component in Literature
            </button>
          )}

          {/* Loading Indicator */}
          {isLoading && (
            <div className="p-4 bg-surface-container border border-outline-variant text-center space-y-2">
              <div className="flex items-center justify-center gap-2">
                <span className="w-2 h-2 bg-primary inline-block animate-ping"></span>
                <span className="font-label-sm text-[10px] text-primary tracking-widest uppercase">
                  [ RETRIEVING ENGINEERING LITERATURE ]
                </span>
              </div>
              <p className="font-body-sm text-[11px] text-secondary">
                Querying semantic vector index and synthesizing grounded trade-offs...
              </p>
            </div>
          )}

          {/* Error Message & Retry */}
          {errorMessage && !isLoading && (
            <div className="p-3 bg-surface-container border border-error/50 text-error space-y-2">
              <div className="flex items-center gap-1.5 font-label-sm text-[10px] uppercase font-bold">
                <span>✕</span>
                <span>EXPLANATION FAILED</span>
              </div>
              <p className="font-body-sm text-[11px] text-secondary leading-normal">
                {errorMessage}
              </p>
              <button
                type="button"
                onClick={() => handleFetchExplanation()}
                className="px-2 py-1 bg-surface text-error border border-error/40 font-label-sm text-[10px] uppercase tracking-wider hover:bg-error/10 transition-colors"
              >
                Retry Request
              </button>
            </div>
          )}

          {/* Rendered Explanation */}
          {explanationData && !isLoading && (
            <div className="space-y-3 pt-2">
              <div className="bg-surface-container p-3 border border-outline-variant space-y-3">
                <div className="prose prose-invert max-w-none text-[12px] leading-relaxed text-secondary font-body-sm space-y-2.5">
                  {explanationData.explanation.split('\n\n').map((paragraph, pIdx) => {
                    if (paragraph.startsWith('## ')) {
                      return (
                        <h4
                          key={pIdx}
                          className="font-label-sm text-[11px] text-primary tracking-wider uppercase font-bold border-b border-outline-variant pb-1 mt-3 first:mt-0"
                        >
                          {paragraph.replace(/^##\s*/, '')}
                        </h4>
                      )
                    }
                    if (paragraph.startsWith('> ')) {
                      return (
                        <blockquote
                          key={pIdx}
                          className="border-l-2 border-primary pl-2.5 py-0.5 text-secondary text-[11px] italic bg-surface/40"
                        >
                          {renderFormattedText(paragraph.replace(/^>\s*/, ''), explanationData.citations)}
                        </blockquote>
                      )
                    }
                    if (paragraph.startsWith('- ')) {
                      return (
                        <ul key={pIdx} className="space-y-1 my-1">
                          {paragraph.split('\n').map((line, lIdx) => (
                            <li key={lIdx} className="flex items-start gap-1.5">
                              <span className="text-outline select-none">•</span>
                              <span>{renderFormattedText(line.replace(/^-\s*/, ''), explanationData.citations)}</span>
                            </li>
                          ))}
                        </ul>
                      )
                    }
                    return (
                      <p key={pIdx} className="leading-relaxed">
                        {renderFormattedText(paragraph, explanationData.citations)}
                      </p>
                    )
                  })}
                </div>

                {/* Related Components in Explanation */}
                {explanationData.relatedComponentIds &&
                  explanationData.relatedComponentIds.length > 0 && (
                    <div className="border-t border-outline-variant pt-2.5">
                      <span className="font-label-sm text-[10px] text-outline uppercase tracking-wider block mb-1.5">
                        RELATED ARCHITECTURAL COMPONENTS
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {explanationData.relatedComponentIds.map((relId) => {
                          const relComp = architecture.components.find((c) => c.id === relId)
                          return (
                            <button
                              key={relId}
                              type="button"
                              onClick={() => onSelectComponent(relId)}
                              className="px-2 py-0.5 bg-surface border border-outline-variant hover:border-primary text-secondary hover:text-primary font-label-sm text-[10px] uppercase transition-colors"
                              title={`Inspect ${relComp ? relComp.name : relId}`}
                            >
                              → {relComp ? relComp.name : relId}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )}

                {/* Grounded Citations in Explanation */}
                {explanationData.citations && explanationData.citations.length > 0 ? (
                  <div className="border-t border-outline-variant pt-2.5">
                    <span className="font-label-sm text-[10px] text-primary uppercase tracking-wider block mb-1">
                      SUPPORTING LITERATURE CITATIONS ({explanationData.citations.length})
                    </span>
                    <div className="space-y-1.5 mt-1.5">
                      {explanationData.citations.map((cite) => {
                        const canonicalUrl = getCanonicalUrl(cite)
                        const provenance = getProvenance(cite)
                        return (
                          <div
                            key={cite.id}
                            className="p-1.5 bg-surface border border-outline-variant text-[10px]"
                          >
                            <div className="flex items-start justify-between gap-1">
                              <span className="font-label-sm text-on-surface block font-medium">
                                {cite.sourceTitle}
                              </span>
                              {provenance && (
                                <span
                                  title={
                                    provenance === 'freshly-retrieved'
                                      ? 'Freshly retrieved during this deep analysis'
                                      : 'Inherited from generated architecture snapshot'
                                  }
                                  className="text-[8px] uppercase tracking-wider px-1 py-0.2 bg-surface border border-outline-variant text-outline shrink-0"
                                >
                                  {provenance === 'freshly-retrieved' ? 'RETRIEVED' : 'ARCHITECTURE'}
                                </span>
                              )}
                            </div>
                            {cite.author && (
                              <span className="text-secondary text-[9px] block">
                                {cite.author}
                              </span>
                            )}
                            {canonicalUrl && (
                              <a
                                href={canonicalUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-primary hover:underline text-[9px] uppercase tracking-wider mt-0.5 inline-block"
                              >
                                Open Reference ↗
                              </a>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="border-t border-outline-variant pt-2.5">
                    <span className="font-label-sm text-[10px] text-outline uppercase tracking-wider block mb-1">
                      SUPPORTING LITERATURE CITATIONS (0)
                    </span>
                    <p className="font-body-sm text-[11px] text-outline italic">
                      No external literature citations were directly cited for this specific inquiry.
                    </p>
                  </div>
                )}
              </div>

              {/* Refresh Button */}
              <button
                type="button"
                onClick={() => handleFetchExplanation()}
                className="w-full py-1.5 bg-surface-container border border-outline-variant text-secondary hover:text-on-surface font-label-sm text-[10px] uppercase tracking-wider transition-colors"
              >
                Re-Analyze with Different Focus
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  )
}
