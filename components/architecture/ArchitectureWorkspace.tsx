'use client'

/**
 * Arca Architecture Workspace Screen (Phase 7)
 *
 * Primary visualizer workspace screen hosting the interactive architecture canvas,
 * component inspector drawer, state synchronization, and loading/error states
 * matching the Google Stitch design system.
 */

import { useEffect, useMemo } from 'react'
import { Footer } from '@/components/shell'
import {
  useArchitectureState,
  useSelectionState,
  useUiState,
} from '@/state'
import { ArchitectureDiagram } from './ArchitectureDiagram'

export function ArchitectureWorkspace() {
  const { architecture, generationRequest } = useArchitectureState()
  const { selectedComponentId, setSelectedComponentId, clearSelectedComponent } =
    useSelectionState()
  const { goToHome } = useUiState()

  // Reset selection if active selectedComponentId is not in current architecture
  useEffect(() => {
    if (selectedComponentId && architecture) {
      const exists = architecture.components.some((comp) => comp.id === selectedComponentId)
      if (!exists) {
        clearSelectedComponent()
      }
    } else if (selectedComponentId && !architecture) {
      clearSelectedComponent()
    }
  }, [architecture, selectedComponentId, clearSelectedComponent])

  // Resolve selected component object from canonical architecture
  const selectedComponent = useMemo(() => {
    if (!architecture || !selectedComponentId) return null
    return (
      architecture.components.find((comp) => comp.id === selectedComponentId) ?? null
    )
  }, [architecture, selectedComponentId])

  return (
    <div
      data-testid="architecture-workspace-screen"
      className="w-full h-full flex flex-col justify-between relative bg-surface select-none overflow-hidden"
    >
      {/* Blueprint background grid */}
      <div className="absolute inset-0 blueprint-grid pointer-events-none opacity-30 z-0"></div>

      {/* TOP WORKSPACE NAVIGATION BAR */}
      <header className="w-full h-14 px-gutter flex items-center justify-between border-b border-outline-variant bg-surface select-none z-20 shrink-0">
        <div className="flex items-center space-x-6">
          {/* Back to Home Action */}
          <button
            type="button"
            onClick={goToHome}
            className="flex items-center gap-2 font-label-md text-label-md text-secondary hover:text-primary transition-colors duration-150 cursor-pointer tracking-wider uppercase"
          >
            <span
              className="material-symbols-outlined text-[16px] leading-none"
              data-icon="arrow_back"
            >
              arrow_back
            </span>
            <span>PROMPT</span>
          </button>

          <div className="w-[1px] h-4 bg-outline-variant"></div>

          {/* Architecture Title and Subtitle */}
          <div className="flex items-center gap-3">
            <span className="font-display text-headline-sm tracking-tight text-on-surface font-semibold truncate max-w-md">
              {architecture?.title ?? 'SYSTEM ARCHITECTURE'}
            </span>
            {architecture && (
              <span className="font-label-sm text-label-sm text-outline tracking-wider uppercase">
                V.{architecture.version ?? '1.0.0'}
              </span>
            )}
          </div>
        </div>

        {/* Right Stats & Controls */}
        <div className="flex items-center space-x-6">
          {architecture && (
            <div className="flex items-center gap-4 text-secondary font-label-sm text-label-sm tracking-wider">
              <span>
                {architecture.components.length}{' '}
                {architecture.components.length === 1 ? 'NODE' : 'NODES'}
              </span>
              <span className="text-outline-variant">/</span>
              <span>
                {architecture.connections.length}{' '}
                {architecture.connections.length === 1 ? 'EDGE' : 'EDGES'}
              </span>
            </div>
          )}

          {selectedComponentId && (
            <button
              type="button"
              onClick={clearSelectedComponent}
              className="px-2.5 py-1 border border-outline-variant bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface font-label-sm text-[10px] tracking-wider uppercase transition-colors"
            >
              CLEAR SELECTION
            </button>
          )}
        </div>
      </header>

      {/* MAIN DIAGRAM WORKSPACE AREA */}
      <main className="flex-1 relative flex overflow-hidden z-10">
        {/* State 1: Generating / Loading */}
        {generationRequest.status === 'pending' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-surface/90 z-30">
            <div className="flex items-center gap-3 mb-4">
              <span className="w-2 h-2 bg-primary-container inline-block animate-ping"></span>
              <span className="font-label-md text-label-md text-primary tracking-widest uppercase">
                [ STAGE.SYNTHESIS // COMPUTING TOPOLOGY ]
              </span>
            </div>
            <h2 className="font-headline-md text-on-surface font-display mb-2">
              Generating System Architecture...
            </h2>
            <p className="font-body-md text-secondary max-w-md text-center">
              Synthesizing distributed components, verifying protocols, and calculating graph layout.
            </p>
          </div>
        )}

        {/* State 2: Generation Error */}
        {generationRequest.status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-8 bg-surface/95 z-30">
            <div className="border border-error/40 bg-surface-container-low max-w-lg p-6 text-center">
              <div className="flex items-center justify-center gap-2 text-error font-label-sm mb-3">
                <span className="material-symbols-outlined text-[18px]">error</span>
                <span>COMPILATION FAILED</span>
              </div>
              <h2 className="font-headline-md text-on-surface font-display mb-3">
                Unable to synthesize architecture
              </h2>
              <p className="font-body-sm text-secondary mb-6 leading-relaxed">
                {generationRequest.error ||
                  'The architecture generation service could not complete the request.'}
              </p>
              <button
                type="button"
                onClick={goToHome}
                className="bg-primary-container text-on-primary-container font-label-md text-label-md px-5 py-2.5 uppercase tracking-wider transition-colors hover:bg-primary font-semibold"
              >
                Return to Prompt
              </button>
            </div>
          </div>
        )}

        {/* State 3: Empty (no architecture loaded) */}
        {!architecture && generationRequest.status !== 'pending' && generationRequest.status !== 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-8 z-20">
            <div className="text-center max-w-md">
              <span className="font-label-sm text-label-sm text-outline tracking-widest uppercase mb-2 block">
                [ CANVAS.EMPTY ]
              </span>
              <h2 className="font-headline-md text-on-surface font-display mb-3">
                No Architecture Loaded
              </h2>
              <p className="font-body-md text-secondary mb-6">
                Enter a system specification on the prompt screen to synthesize a grounded architecture model.
              </p>
              <button
                type="button"
                onClick={goToHome}
                className="bg-primary-container text-[#141312] font-label-md text-label-md px-5 py-2.5 uppercase tracking-wider transition-colors hover:bg-primary font-semibold"
              >
                Go to Prompt Screen
              </button>
            </div>
          </div>
        )}

        {/* State 4: Valid Architecture Graph Canvas */}
        {architecture && (
          <div className="w-full h-full relative flex">
            {/* React Flow Graph Visualizer */}
            <div className="flex-1 h-full relative">
              <ArchitectureDiagram
                architecture={architecture}
                selectedComponentId={selectedComponentId}
                onSelectComponent={setSelectedComponentId}
              />
            </div>

            {/* Selected Component Detail Drawer (Sidebar / Strip) */}
            {selectedComponent && (
              <aside
                data-testid="selected-component-inspector"
                className="w-80 h-full border-l border-outline-variant bg-surface-container-low flex flex-col z-20 overflow-y-auto"
              >
                {/* Header */}
                <div className="px-4 py-3 border-b border-outline-variant flex items-center justify-between bg-surface-container">
                  <div className="flex items-center gap-2">
                    <span className="font-label-sm text-[10px] uppercase tracking-wider text-primary font-bold">
                      [{selectedComponent.type}]
                    </span>
                    <span className="font-label-sm text-[10px] text-outline">
                      {selectedComponent.id}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={clearSelectedComponent}
                    className="text-secondary hover:text-on-surface font-label-sm text-xs cursor-pointer p-1"
                    title="Close component inspector"
                  >
                    ✕
                  </button>
                </div>

                {/* Content */}
                <div className="p-4 space-y-4">
                  <div>
                    <h3 className="font-display text-headline-sm text-on-surface font-semibold mb-1">
                      {selectedComponent.name}
                    </h3>
                    <p className="font-body-sm text-secondary leading-relaxed">
                      {selectedComponent.description}
                    </p>
                  </div>

                  {/* Architectural Rationale */}
                  {selectedComponent.rationale && (
                    <div className="border-t border-outline-variant pt-3">
                      <span className="font-label-sm text-[10px] text-primary tracking-wider uppercase block mb-1">
                        DESIGN RATIONALE
                      </span>
                      <p className="font-body-sm text-on-surface/90 text-[12px] leading-relaxed">
                        {selectedComponent.rationale}
                      </p>
                    </div>
                  )}

                  {/* Trade-Offs */}
                  {selectedComponent.tradeOffs && selectedComponent.tradeOffs.length > 0 && (
                    <div className="border-t border-outline-variant pt-3">
                      <span className="font-label-sm text-[10px] text-outline tracking-wider uppercase block mb-1.5">
                        ACCEPTED TRADE-OFFS
                      </span>
                      <ul className="space-y-1">
                        {selectedComponent.tradeOffs.map((tradeOff, idx) => (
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
                  {selectedComponent.alternatives && selectedComponent.alternatives.length > 0 && (
                    <div className="border-t border-outline-variant pt-3">
                      <span className="font-label-sm text-[10px] text-outline tracking-wider uppercase block mb-1.5">
                        EVALUATED ALTERNATIVES
                      </span>
                      <div className="space-y-2">
                        {selectedComponent.alternatives.map((alt, idx) => (
                          <div key={idx} className="bg-surface-container p-2 border border-outline-variant/60">
                            <span className="font-label-sm text-[11px] text-on-surface font-medium block">
                              {alt.name}
                            </span>
                            {alt.rationale && (
                              <span className="font-body-sm text-[11px] text-secondary mt-0.5 block">
                                {alt.rationale}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Citations Grounding Count */}
                  {selectedComponent.citationIds && selectedComponent.citationIds.length > 0 && (
                    <div className="border-t border-outline-variant pt-3">
                      <span className="font-label-sm text-[10px] text-primary tracking-wider uppercase block mb-1">
                        GROUNDING EVIDENCE
                      </span>
                      <div className="flex items-center gap-1.5 text-secondary font-label-sm text-[11px]">
                        <span className="w-1.5 h-1.5 bg-primary rounded-none"></span>
                        <span>
                          {selectedComponent.citationIds.length} verified citation(s)
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </aside>
            )}
          </div>
        )}
      </main>

      {/* FOOTER */}
      <Footer />
    </div>
  )
}
