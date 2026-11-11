'use client'

/**
 * Arca Architecture Workspace Screen (Phase 7)
 *
 * Primary visualizer workspace screen hosting the interactive architecture canvas,
 * component inspector drawer, state synchronization, and loading/error states
 * matching the Google Stitch design system.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { Footer } from '@/components/shell'
import {
  useArchitectureState,
  useQaState,
  useRequirementsState,
  useSelectionState,
  useUiState,
} from '@/state'
import { ArchitectureDiagram } from './ArchitectureDiagram'
import { ArchitectureQaDrawer } from './ArchitectureQaDrawer'
import { ComponentInspector } from './ComponentInspector'
import { RequirementsPanel } from './RequirementsPanel'

export function ArchitectureWorkspace() {
  const { architecture, generationRequest } = useArchitectureState()
  const { requirements: contextRequirements } = useRequirementsState()
  const { selectedComponentId, setSelectedComponentId, clearSelectedComponent } =
    useSelectionState()
  const { messages, clearMessages } = useQaState()
  const { goToHome } = useUiState()

  const [isQaOpen, setIsQaOpen] = useState(false)
  const [isRequirementsOpen, setIsRequirementsOpen] = useState(false)
  const prevArchitectureIdRef = useRef(architecture?.id)

  const activeRequirements = architecture?.requirements ?? contextRequirements

  // Reset drawers and state if a new architecture replaces the current one
  useEffect(() => {
    if (architecture && architecture.id !== prevArchitectureIdRef.current) {
      prevArchitectureIdRef.current = architecture.id
      clearMessages()
      setIsQaOpen(false)
      setIsRequirementsOpen(false)
    }
  }, [architecture, clearMessages])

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
      <header className="w-full h-14 px-3 sm:px-gutter flex items-center justify-between border-b border-outline-variant bg-surface select-none z-20 shrink-0">
        <div className="flex items-center gap-2 sm:gap-4 min-w-0 flex-1 mr-2">
          {/* Back to Home Action */}
          <button
            type="button"
            onClick={goToHome}
            className="flex items-center gap-1 sm:gap-2 font-label-md text-xs sm:text-label-md text-secondary hover:text-primary transition-colors duration-150 cursor-pointer tracking-wider uppercase shrink-0"
          >
            <span
              className="material-symbols-outlined text-[16px] leading-none"
              data-icon="arrow_back"
            >
              arrow_back
            </span>
            <span>PROMPT</span>
          </button>

          <div className="w-[1px] h-4 bg-outline-variant shrink-0"></div>

          {/* Architecture Title and Subtitle */}
          <div className="flex items-center gap-2 min-w-0 truncate">
            <span className="font-display text-xs sm:text-headline-sm tracking-tight text-on-surface font-semibold truncate">
              {architecture?.title ?? 'SYSTEM ARCHITECTURE'}
            </span>
            {architecture && (
              <span className="font-label-sm text-[10px] sm:text-label-sm text-outline tracking-wider uppercase shrink-0 hidden xs:inline-block">
                V.{architecture.version ?? '1.0.0'}
              </span>
            )}
          </div>
        </div>

        {/* Right Stats & Controls */}
        <div className="flex items-center gap-2 sm:gap-4 shrink-0">
          {architecture && (
            <>
              {/* Desktop / Tablet Stats */}
              <div className="hidden sm:flex items-center gap-3 text-secondary font-label-sm text-label-sm tracking-wider">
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
              {/* Compact Mobile Stats */}
              <div className="flex sm:hidden items-center text-[10px] text-outline font-label-sm font-mono">
                <span>{architecture.components.length}N/{architecture.connections.length}E</span>
              </div>
            </>
          )}

          {/* Architecture Requirements & Constraints Toggle Action */}
          {architecture && (
            <button
              type="button"
              onClick={() => {
                setIsRequirementsOpen((prev) => !prev)
                setIsQaOpen(false)
              }}
              className={`px-2 py-0.5 sm:px-2.5 sm:py-1 border text-[9px] sm:text-[10px] tracking-wider uppercase font-label-sm transition-colors shrink-0 flex items-center gap-1 ${
                isRequirementsOpen
                  ? 'border-primary bg-primary/10 text-primary font-bold'
                  : 'border-outline-variant bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface'
              }`}
              title="Toggle Requirements & Constraints"
              aria-label="Toggle Requirements & Constraints"
              aria-expanded={isRequirementsOpen}
            >
              <span className="material-symbols-outlined text-[13px] leading-none">rule</span>
              <span>REQUIREMENTS</span>
            </button>
          )}

          {/* Architecture Q&A Toggle Action */}
          {architecture && (
            <button
              type="button"
              onClick={() => {
                setIsQaOpen((prev) => !prev)
                setIsRequirementsOpen(false)
              }}
              className={`px-2 py-0.5 sm:px-2.5 sm:py-1 border text-[9px] sm:text-[10px] tracking-wider uppercase font-label-sm transition-colors shrink-0 flex items-center gap-1 ${
                isQaOpen
                  ? 'border-primary bg-primary/10 text-primary font-bold'
                  : 'border-outline-variant bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface'
              }`}
              title="Toggle Architecture Q&A"
              aria-label="Toggle Architecture Q&A"
              aria-expanded={isQaOpen}
            >
              <span className="material-symbols-outlined text-[13px] leading-none">forum</span>
              <span>Q&A{messages.length > 0 ? ` (${messages.length})` : ''}</span>
            </button>
          )}

          {selectedComponentId && (
            <button
              type="button"
              onClick={clearSelectedComponent}
              className="px-2 py-0.5 sm:px-2.5 sm:py-1 border border-outline-variant bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface font-label-sm text-[9px] sm:text-[10px] tracking-wider uppercase transition-colors shrink-0"
            >
              <span className="hidden sm:inline">CLEAR SELECTION</span>
              <span className="sm:hidden">CLEAR</span>
            </button>
          )}
        </div>
      </header>

      {/* MAIN DIAGRAM WORKSPACE AREA */}
      <main className="flex-1 relative flex overflow-hidden z-10 min-w-0 min-h-0">
        {/* State 1: Generating / Loading */}
        {generationRequest.status === 'pending' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 bg-surface/90 z-30">
            <div className="flex items-center gap-3 mb-4">
              <span className="w-2 h-2 bg-primary-container inline-block animate-ping"></span>
              <span className="font-label-md text-label-md text-primary tracking-widest uppercase">
                [ STAGE.SYNTHESIS // COMPUTING TOPOLOGY ]
              </span>
            </div>
            <h2 className="font-headline-md text-on-surface font-display mb-2 text-center">
              Generating System Architecture...
            </h2>
            <p className="font-body-md text-secondary max-w-md text-center">
              Synthesizing distributed components, verifying protocols, and calculating graph layout.
            </p>
          </div>
        )}

        {/* State 2: Generation Error */}
        {generationRequest.status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 sm:p-8 bg-surface/95 z-30">
            <div className="border border-error/40 bg-surface-container-low max-w-lg p-4 sm:p-6 text-center mx-4">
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
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 sm:p-8 z-20">
            <div className="text-center max-w-md mx-4">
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
          <div className="w-full h-full relative flex min-w-0 min-h-0 overflow-hidden">
            {/* React Flow Graph Visualizer */}
            <div className="flex-1 w-full h-full min-w-0 min-h-0 relative">
              <ArchitectureDiagram
                architecture={architecture}
                selectedComponentId={selectedComponentId}
                onSelectComponent={setSelectedComponentId}
              />
            </div>

            {/* Architecture Requirements & Constraints Panel */}
            {isRequirementsOpen && (
              <RequirementsPanel
                requirements={activeRequirements}
                assumptions={architecture.assumptions}
                onClose={() => setIsRequirementsOpen(false)}
                onSwitchToQa={() => {
                  setIsRequirementsOpen(false)
                  setIsQaOpen(true)
                }}
                onSwitchToInspector={
                  selectedComponent ? () => setIsRequirementsOpen(false) : undefined
                }
                hasSelectedComponent={Boolean(selectedComponent)}
              />
            )}

            {/* Architecture Q&A Drawer */}
            {!isRequirementsOpen && isQaOpen && (
              <ArchitectureQaDrawer
                architecture={architecture}
                selectedComponentId={selectedComponentId}
                onSelectComponent={setSelectedComponentId}
                onClose={() => setIsQaOpen(false)}
                onSwitchToInspector={() => setIsQaOpen(false)}
                onSwitchToRequirements={() => {
                  setIsQaOpen(false)
                  setIsRequirementsOpen(true)
                }}
                hasSelectedComponent={Boolean(selectedComponent)}
              />
            )}

            {/* Selected Component Detail Drawer (When not in Q&A or Requirements mode) */}
            {!isRequirementsOpen && !isQaOpen && selectedComponent && (
              <ComponentInspector
                key={selectedComponent.id}
                component={selectedComponent}
                architecture={architecture}
                onClose={clearSelectedComponent}
                onSelectComponent={setSelectedComponentId}
                onSwitchToQa={() => {
                  setIsRequirementsOpen(false)
                  setIsQaOpen(true)
                }}
                onSwitchToRequirements={() => {
                  setIsQaOpen(false)
                  setIsRequirementsOpen(true)
                }}
              />
            )}
          </div>
        )}
      </main>

      {/* FOOTER */}
      <Footer />
    </div>
  )
}
