'use client'

/**
 * Arca Architecture-Aware Q&A Drawer (Phase 9)
 *
 * Dedicated conversational inquiry drawer presenting grounded answers,
 * authentic literature citations, referenced component navigation,
 * and context scoping (system-wide vs focused component) matching
 * the Google Stitch design language.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { parseApiResponse, isAbortError, getSafeErrorMessage } from '@/utils/api-client'
import type { QaRequest, QaResponse } from '@/contracts/qa'
import type { Architecture } from '@/domain/architecture'
import type { Citation } from '@/domain/citation'
import { sanitizeCitationUrl } from '@/utils/url'
import { useQaState, useUiState } from '@/state'
import { createErrorRequest, createPendingRequest, createSuccessRequest } from '@/state/request'

function getCanonicalUrl(cite: Citation): string | undefined {
  const url = cite.metadata?.canonicalUrl ?? cite.metadata?.canonical_url
  return sanitizeCitationUrl(url)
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
    const label = cite
      ? cite.chunkId
        ? `CITE:${cite.chunkId.slice(0, 14)}...`
        : `CITE:${cite.id}`
      : `CITE:${citeId}`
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

export interface ArchitectureQaDrawerProps {
  readonly architecture: Architecture
  readonly selectedComponentId?: string | null
  readonly onSelectComponent?: (componentId: string) => void
  readonly onClose: () => void
  readonly onSwitchToInspector?: () => void
  readonly onSwitchToRequirements?: () => void
  readonly hasSelectedComponent?: boolean
}

export function ArchitectureQaDrawer({
  architecture,
  selectedComponentId,
  onSelectComponent,
  onClose,
  onSwitchToInspector,
  onSwitchToRequirements,
  hasSelectedComponent = false,
}: ArchitectureQaDrawerProps) {
  const { messages, currentQuestion, setCurrentQuestion, addMessage, setQaRequest } =
    useQaState()
  const { goToSignIn } = useUiState()

  const [inputQuestion, setInputQuestion] = useState(currentQuestion)
  const [scopeToComponent, setScopeToComponent] = useState(Boolean(selectedComponentId))
  const [isLoading, setIsLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [isMobileMinimized, setIsMobileMinimized] = useState(false)
  const [expandedCitationId, setExpandedCitationId] = useState<string | null>(null)
  const [conversationCitations, setConversationCitations] = useState<Citation[]>([])

  const abortControllerRef = useRef<AbortController | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const currentArchitectureIdRef = useRef(architecture.id)

  // Reset conversation citations, loading, and error state when architecture changes
  const [prevArchId, setPrevArchId] = useState(architecture.id)
  if (prevArchId !== architecture.id) {
    setPrevArchId(architecture.id)
    setConversationCitations([])
    setErrorMessage(null)
    setIsLoading(false)
  }

  // Abort pending in-flight requests and sync active architecture ref when architecture changes
  useEffect(() => {
    currentArchitectureIdRef.current = architecture.id
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [architecture.id])

  // Sync selected component scoping default when selected component changes
  const [prevSelectedId, setPrevSelectedId] = useState(selectedComponentId)
  if (prevSelectedId !== selectedComponentId) {
    setPrevSelectedId(selectedComponentId)
    setScopeToComponent(Boolean(selectedComponentId))
  }

  // Combined index of all authentic citations (architecture + freshly retrieved)
  const allAvailableCitationsMap = useMemo(() => {
    const map = new Map<string, Citation>()
    for (const c of architecture.citations ?? []) {
      map.set(c.id, c)
      if (c.chunkId) map.set(c.chunkId, c)
    }
    for (const c of conversationCitations) {
      map.set(c.id, c)
      if (c.chunkId) map.set(c.chunkId, c)
    }
    return map
  }, [architecture.citations, conversationCitations])

  const allAvailableCitationsList = useMemo(() => {
    return Array.from(allAvailableCitationsMap.values())
  }, [allAvailableCitationsMap])

  // Scroll to bottom when new messages arrive
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length, isLoading])

  // Cleanup in-flight requests on unmount
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
    }
  }, [])

  const selectedComponent = selectedComponentId
    ? architecture.components.find((c) => c.id === selectedComponentId) ?? null
    : null

  const handleSendQuestion = async (questionText?: string) => {
    const rawQuestion = (questionText ?? inputQuestion).trim()
    if (!rawQuestion || isLoading) return

    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }
    const controller = new AbortController()
    abortControllerRef.current = controller

    setIsLoading(true)
    setErrorMessage(null)
    setInputQuestion('')
    setCurrentQuestion('')

    // 1. Add User Message to History
    addMessage({
      role: 'user',
      content: rawQuestion,
      referencedComponentIds: scopeToComponent && selectedComponent ? [selectedComponent.id] : [],
    })

    const startedAt = Date.now()
    setQaRequest(createPendingRequest())

    const payload: QaRequest = {
      question: rawQuestion,
      architecture,
      selectedComponentId: scopeToComponent && selectedComponent ? selectedComponent.id : undefined,
      conversationHistory: messages,
    }

    try {
      const res = await fetch('/api/qa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        signal: controller.signal,
        body: JSON.stringify(payload),
      })

      const data = await parseApiResponse<QaResponse>(
        res,
        'Failed to generate architecture-aware answer.'
      )

      if (
        controller.signal.aborted ||
        abortControllerRef.current !== controller ||
        currentArchitectureIdRef.current !== payload.architecture.id
      ) {
        return
      }

      if (data.success && data.data) {
        // Cache newly retrieved citations locally
        if (data.data.citations && data.data.citations.length > 0) {
          const freshCitations = data.data.citations
          setConversationCitations((prev) => {
            const existingIds = new Set(prev.map((c) => c.id))
            const added = freshCitations.filter((c) => !existingIds.has(c.id))
            return [...prev, ...added]
          })
        }

        addMessage({
          role: 'assistant',
          content: data.data.answer,
          citationIds: data.data.citations.map((c) => c.id),
          referencedComponentIds: data.data.referencedComponentIds,
        })
        setQaRequest(createSuccessRequest(startedAt))
      } else {
        if (
          !data.success &&
          (data.error?.statusCode === 401 || data.error?.code === 'UNAUTHORIZED')
        ) {
          const authErr =
            data.error.message || 'Authentication required. Please sign in with Google.'
          setErrorMessage(authErr)
          setQaRequest(createErrorRequest(authErr, startedAt))
          goToSignIn()
          return
        }

        let err =
          !data.success && data.error?.message
            ? data.error.message
            : 'Failed to generate architecture-aware answer.'

        if (
          !data.success &&
          data.error?.retryAfterSeconds &&
          !err.includes(`Retry in ${data.error.retryAfterSeconds}s`)
        ) {
          err = `${err} (Retry in ${data.error.retryAfterSeconds}s)`
        }

        setErrorMessage(err)
        setQaRequest(createErrorRequest(err, startedAt))
      }
    } catch (err) {
      if (
        controller.signal.aborted ||
        abortControllerRef.current !== controller ||
        currentArchitectureIdRef.current !== payload.architecture.id ||
        isAbortError(err)
      ) {
        return
      }
      const msg = getSafeErrorMessage(err, 'Network failure during architecture Q&A.')
      setErrorMessage(msg)
      setQaRequest(createErrorRequest(msg, startedAt))
    } finally {
      if (
        !controller.signal.aborted &&
        abortControllerRef.current === controller &&
        currentArchitectureIdRef.current === payload.architecture.id
      ) {
        setIsLoading(false)
      }
    }
  }

  // Minimized mobile dock bar
  if (isMobileMinimized) {
    return (
      <div
        data-testid="architecture-qa-dock"
        className="absolute bottom-0 left-0 right-0 z-30 h-12 bg-surface-container border-t border-outline-variant flex items-center justify-between px-3 shadow-2xl lg:hidden select-none"
      >
        <div
          className="flex items-center gap-2 min-w-0 cursor-pointer flex-1 mr-2"
          onClick={() => setIsMobileMinimized(false)}
        >
          <span className="font-label-sm text-[9px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [Q&A]
          </span>
          <span className="font-display text-[12px] text-on-surface font-semibold truncate">
            {messages.length > 0
              ? `${messages.length} message${messages.length === 1 ? '' : 's'}`
              : 'Ask a question...'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsMobileMinimized(false)}
            className="px-2 py-1 bg-primary-container text-on-primary-container font-label-sm text-[10px] uppercase font-bold tracking-wider hover:bg-primary transition-colors flex items-center gap-0.5"
          >
            <span>DETAILS</span>
            <span className="text-[12px] leading-none">▲</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-secondary hover:text-on-surface font-label-sm text-xs cursor-pointer p-1 transition-colors"
          >
            ✕
          </button>
        </div>
      </div>
    )
  }

  return (
    <aside
      data-testid="architecture-qa-drawer"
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
          {onSwitchToRequirements && (
            <button
              type="button"
              onClick={onSwitchToRequirements}
              className="px-2 py-0.5 font-label-sm text-[9px] uppercase tracking-wider text-secondary hover:text-on-surface border border-outline-variant hover:border-outline bg-surface transition-colors shrink-0"
              title="Switch to Requirements & Constraints"
            >
              REQ
            </button>
          )}
          <span className="font-label-sm text-[9px] sm:text-[10px] uppercase tracking-wider text-primary font-bold px-1.5 py-0.5 border border-primary/30 bg-primary/10 shrink-0">
            [Q&A]
          </span>
          <span className="font-display text-[11px] sm:text-[12px] text-on-surface font-semibold truncate">
            ARCHITECTURE Q&A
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
            title="Close Q&A drawer"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Scope Context Banner */}
      {selectedComponent && (
        <div className="px-3 py-1.5 bg-surface-container border-b border-outline-variant/50 flex items-center justify-between text-[10px] font-label-sm select-none">
          <div className="flex items-center gap-1.5 min-w-0 truncate mr-2">
            <span className="text-outline uppercase">FOCUS:</span>
            <span className="text-on-surface font-semibold truncate">{selectedComponent.name}</span>
          </div>
          <button
            type="button"
            onClick={() => setScopeToComponent(!scopeToComponent)}
            className={`px-1.5 py-0.5 uppercase tracking-wider text-[9px] font-bold border transition-colors shrink-0 ${
              scopeToComponent
                ? 'bg-primary/10 border-primary/40 text-primary'
                : 'bg-surface border-outline-variant text-secondary hover:text-on-surface'
            }`}
            title={scopeToComponent ? 'Click to query entire architecture' : 'Click to scope query to selected component'}
          >
            {scopeToComponent ? 'SCOPED' : 'SYSTEM-WIDE'}
          </button>
        </div>
      )}

      {/* Message History Content */}
      <div className="p-3 sm:p-4 space-y-4 overflow-y-auto flex-1 min-h-0">
        {messages.length === 0 && !isLoading && (
          <div className="text-center py-6 px-2 space-y-4 select-none">
            <span className="material-symbols-outlined text-outline text-[28px] block mx-auto">
              forum
            </span>
            <div>
              <p className="font-display text-on-surface text-sm font-semibold mb-1">
                Ask About This Architecture
              </p>
              <p className="font-body-sm text-secondary text-xs leading-relaxed max-w-xs mx-auto">
                Explore design rationale, failover modes, scaling bottlenecks, and engineering trade-offs grounded in literature.
              </p>
            </div>

            {/* Quick Prompt Suggestions */}
            <div className="space-y-1.5 text-left pt-2">
              <span className="font-label-sm text-[9px] uppercase tracking-wider text-outline block mb-1">
                SUGGESTED INQUIRIES:
              </span>
              <button
                type="button"
                onClick={() => handleSendQuestion('Why did we choose this database?')}
                className="w-full text-left p-2 border border-outline-variant bg-surface hover:bg-surface-container hover:border-primary/40 transition-colors text-xs text-on-surface font-mono block"
              >
                &ldquo;Why did we choose this database?&rdquo;
              </button>
              <button
                type="button"
                onClick={() => handleSendQuestion('What happens if a core service or message queue fails?')}
                className="w-full text-left p-2 border border-outline-variant bg-surface hover:bg-surface-container hover:border-primary/40 transition-colors text-xs text-on-surface font-mono block"
              >
                &ldquo;What happens if a core service or message queue fails?&rdquo;
              </button>
              <button
                type="button"
                onClick={() => handleSendQuestion('What architectural changes are required at 10x traffic?')}
                className="w-full text-left p-2 border border-outline-variant bg-surface hover:bg-surface-container hover:border-primary/40 transition-colors text-xs text-on-surface font-mono block"
              >
                &ldquo;What architectural changes are required at 10x traffic?&rdquo;
              </button>
            </div>
          </div>
        )}

        {/* Render Conversation Messages */}
        {messages.map((msg) => {
          const isUser = msg.role === 'user'

          return (
            <div
              key={msg.id}
              className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} space-y-1`}
            >
              <div className="flex items-center gap-1.5 text-[9px] font-mono text-outline select-none px-1">
                <span>{isUser ? '[USER]' : '[ARCA ARCHITECT]'}</span>
                <span>•</span>
                <span>{new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
              </div>

              <div
                className={`p-3 max-w-[95%] text-xs leading-relaxed border ${
                  isUser
                    ? 'bg-primary-container/20 border-primary/30 text-on-surface'
                    : 'bg-surface border-outline-variant text-on-surface'
                }`}
              >
                <div className="whitespace-pre-wrap">
                  {renderFormattedText(msg.content, allAvailableCitationsList)}
                </div>

                {/* Referenced Components Navigation Chips (Strictly validated against current architecture) */}
                {!isUser && msg.referencedComponentIds && msg.referencedComponentIds.length > 0 && (
                  <div className="mt-3 pt-2 border-t border-outline-variant/60 flex flex-wrap items-center gap-1.5">
                    <span className="font-label-sm text-[9px] uppercase tracking-wider text-outline select-none">
                      REFERENCED:
                    </span>
                    {msg.referencedComponentIds
                      .filter((cId) => architecture.components.some((comp) => comp.id === cId))
                      .map((cId) => {
                        const comp = architecture.components.find((c) => c.id === cId)!
                        return (
                          <button
                            key={cId}
                            type="button"
                            onClick={() => onSelectComponent?.(cId)}
                            className="px-1.5 py-0.5 border border-outline-variant bg-surface-container hover:border-primary/50 text-[10px] font-mono text-primary hover:text-on-surface transition-colors cursor-pointer"
                            title={`Select ${comp.name} in diagram`}
                          >
                            [{comp.name}]
                          </button>
                        )
                      })}
                  </div>
                )}

                {/* Grounding Citations Accordion */}
                {!isUser && msg.citationIds && msg.citationIds.length > 0 && (
                  <div className="mt-2 pt-2 border-t border-outline-variant/60 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-label-sm text-[9px] uppercase tracking-wider text-outline select-none block">
                        GROUNDING CITATIONS ({msg.citationIds.length}):
                      </span>
                    </div>
                    {msg.citationIds.map((cId) => {
                      const cite = allAvailableCitationsMap.get(cId)
                      const isExpanded = expandedCitationId === cId
                      const canonicalUrl = cite ? getCanonicalUrl(cite) : undefined
                      const isRetrieved = cite?.metadata?.provenance === 'retrieved'

                      return (
                        <div
                          key={cId}
                          className="border border-outline-variant/50 bg-surface-container p-2 text-[10px]"
                        >
                          <div
                            className="flex items-center justify-between cursor-pointer"
                            onClick={() => setExpandedCitationId(isExpanded ? null : cId)}
                          >
                            <div className="flex items-center gap-1.5 min-w-0 mr-2">
                              {cite && (
                                <span
                                  className={`text-[8px] font-mono uppercase px-1 py-0.2 shrink-0 border ${
                                    isRetrieved
                                      ? 'bg-primary/10 text-primary border-primary/30'
                                      : 'bg-surface text-outline border-outline-variant'
                                  }`}
                                >
                                  {isRetrieved ? 'RETRIEVED' : 'ARCHITECTURE'}
                                </span>
                              )}
                              <span className="font-semibold text-on-surface truncate">
                                {cite ? cite.sourceTitle : cId}
                              </span>
                            </div>
                            <span className="text-[10px] text-outline font-mono shrink-0">
                              {isExpanded ? '▲' : '▼'}
                            </span>
                          </div>

                          {isExpanded && cite && (
                            <div className="mt-2 space-y-1.5 text-secondary border-t border-outline-variant/40 pt-1.5">
                              {cite.author && <div>Author: {cite.author}</div>}
                              {cite.metadata?.publisher && <div>Publisher: {String(cite.metadata.publisher)}</div>}
                              {cite.section && <div>Section: {cite.section}</div>}
                              {cite.snippet && (
                                <blockquote className="p-1.5 bg-surface text-[10px] border-l-2 border-primary/50 italic text-on-surface font-mono">
                                  &ldquo;{cite.snippet}&rdquo;
                                </blockquote>
                              )}
                              {canonicalUrl && (
                                <div className="pt-1">
                                  <a
                                    href={canonicalUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="text-primary hover:underline font-mono text-[9px] flex items-center gap-1"
                                  >
                                    <span>VIEW SOURCE</span>
                                    <span>↗</span>
                                  </a>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                    <p className="text-[8px] text-outline font-mono italic pt-1 leading-normal">
                      * Citations indicate authentic literature relevant to this inquiry; they do not imply mathematical claim-level entailment.
                    </p>
                  </div>
                )}
              </div>
            </div>
          )
        })}

        {/* Loading Indicator */}
        {isLoading && (
          <div className="flex items-center gap-2 p-3 border border-outline-variant bg-surface text-xs text-primary font-mono select-none">
            <span className="w-2 h-2 bg-primary inline-block animate-ping"></span>
            <span>[ SYNTHESIZING ARCHITECTURE-AWARE ANSWER... ]</span>
          </div>
        )}

        {/* Error Notice */}
        {errorMessage && (
          <div className="p-3 border border-error/50 bg-error/10 text-xs text-error space-y-2 select-none">
            <div className="flex items-center gap-1.5 font-bold">
              <span className="material-symbols-outlined text-[14px]">error</span>
              <span>INQUIRY FAILED</span>
            </div>
            <p className="leading-relaxed">{errorMessage}</p>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              className="px-2 py-0.5 border border-error/40 hover:bg-error/20 text-[10px] uppercase tracking-wider font-mono cursor-pointer"
            >
              DISMISS
            </button>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input Form Controls */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          handleSendQuestion()
        }}
        className="p-3 border-t border-outline-variant bg-surface-container shrink-0 space-y-2 select-none"
      >
        <div className="relative">
          <textarea
            value={inputQuestion}
            onChange={(e) => {
              setInputQuestion(e.target.value)
              setCurrentQuestion(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleSendQuestion()
              }
            }}
            placeholder={
              selectedComponent && scopeToComponent
                ? `Ask about ${selectedComponent.name}... (Enter to send)`
                : 'Ask about this architecture... (Enter to send)'
            }
            rows={2}
            maxLength={2000}
            disabled={isLoading}
            className="w-full p-2 bg-surface border border-outline-variant focus:border-primary text-xs text-on-surface placeholder:text-outline font-body resize-none focus:outline-none"
          />
        </div>

        <div className="flex items-center justify-between text-[10px] text-outline font-mono">
          <span>{inputQuestion.length}/2000 CHARS</span>
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={isLoading || !inputQuestion.trim()}
              className="px-3 py-1 bg-primary-container text-on-primary-container font-label-sm text-[10px] uppercase font-bold tracking-wider hover:bg-primary transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              SEND
            </button>
          </div>
        </div>
      </form>
    </aside>
  )
}
