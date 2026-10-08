'use client'

import { useState } from 'react'
import type { KeyboardEvent } from 'react'
import { TopNavBar, Footer } from '@/components/shell'

const EXAMPLES = [
  {
    id: '01',
    label: 'URL Shortener',
    prompt:
      'High-throughput distributed URL Shortener handling 100k writes/sec with global low-latency resolution and multi-region replication.',
  },
  {
    id: '02',
    label: 'Chat Application',
    prompt:
      'Real-time fault-tolerant Chat Application with WebSocket gateway clusters, end-to-end encryption, and read receipts.',
  },
  {
    id: '03',
    label: 'Food Delivery',
    prompt:
      'Event-driven Food Delivery dispatch network matching drivers and orders with geospatial routing and geospatial geohash indexing.',
  },
]

export function ArcaHome() {
  const [prompt, setPrompt] = useState('')
  const [isSynthesizing, setIsSynthesizing] = useState(false)
  const [isInitialized, setIsInitialized] = useState(false)

  const handlePopulate = (text: string) => {
    setPrompt(text)
  }

  const handleSubmit = () => {
    if (!prompt.trim()) return

    setIsSynthesizing(true)
    setTimeout(() => {
      setIsSynthesizing(false)
      setIsInitialized(true)
      setTimeout(() => {
        setIsInitialized(false)
      }, 2000)
    }, 600)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSubmit()
    }
  }

  return (
    <>
      {/* Background Blueprint Subtle Grid */}
      <div className="absolute inset-0 blueprint-grid pointer-events-none opacity-40"></div>
      <div
        className="absolute inset-0 pointer-events-none z-0"
        style={{
          background:
            'radial-gradient(65% 50% at 50% 48%, rgba(235, 104, 69, 0.04) 0%, transparent 70%)',
        }}
      ></div>

      {/* Architectural Corner Registration Nodes */}
      <div className="absolute top-2 left-2 text-outline font-label-sm text-label-sm pointer-events-none z-20">
        + [SYS.00]
      </div>
      <div className="absolute top-2 right-2 text-outline font-label-sm text-label-sm pointer-events-none z-20">
        [SYS.01] +
      </div>
      <div className="absolute bottom-2 left-2 text-outline font-label-sm text-label-sm pointer-events-none z-20">
        + [SYS.10]
      </div>
      <div className="absolute bottom-2 right-2 text-outline font-label-sm text-label-sm pointer-events-none z-20">
        [SYS.11] +
      </div>

      {/* TopNavBar without onboarding progress or skip */}
      <TopNavBar isHome={true} />

      {/* MAIN EDITORIAL CONTENT CANVAS */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 md:px-8 lg:px-margin relative z-10 min-h-0 py-4">
        {/* Architectural Framing Hairline Crosshair (Center Top Accent) */}
        <div className="flex items-center gap-4 mb-[clamp(0.75rem,2vh,1.5rem)] opacity-60">
          <span className="h-px w-8 bg-outline-variant"></span>
          <span className="font-label-sm text-label-sm text-primary tracking-widest">
            [ STAGE.INIT // SYSTEM PROMPT ]
          </span>
          <span className="h-px w-8 bg-outline-variant"></span>
        </div>

        {/* Primary Editorial Headline */}
        <div className="text-center max-w-3xl mb-[clamp(0.5rem,1.5vh,1rem)]">
          <h1 className="font-headline-lg text-[clamp(1.75rem,2.5vw,2.25rem)] text-on-surface tracking-tight font-display">
            What do you want to design?
          </h1>
          {/* Supporting Editorial Brief */}
          <p className="font-body-md text-[clamp(0.875rem,1.1vw,1rem)] text-secondary mt-2 max-w-xl mx-auto tracking-normal">
            Describe the system you’re thinking about, and start designing with Arca.
          </p>
        </div>

        {/* Prominent Natural-Language Input Frame (Architectural Brutalist Container) */}
        <div className="w-full max-w-2xl mt-2">
          <div
            className="bg-surface-container-low border border-outline-variant focus-within:border-primary-container transition-all duration-150 relative"
            style={{
              background: 'linear-gradient(rgb(36, 34, 32) 0%, rgb(28, 27, 26) 100%)',
            }}
          >
            {/* Top Slot Metadata Label */}
            <div className="flex items-center justify-between border-b border-outline-variant px-4 py-2 bg-surface-container">
              <div className="flex items-center gap-2">
                <span className="font-label-sm text-label-sm text-primary font-bold">
                  SYSTEM.SPEC
                </span>
                <span className="text-outline-variant font-label-sm text-label-sm">/</span>
                <span className="font-label-sm text-label-sm text-secondary">
                  ARCHITECTURAL CANVAS
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-label-sm text-label-sm text-secondary tracking-widest">
                  AUTOSPEC: ACTIVE
                </span>
                <span className="w-1.5 h-1.5 bg-primary rounded-none"></span>
              </div>
            </div>

            {/* Textarea Interactive Area */}
            <div className="p-4 relative">
              <textarea
                id="system-input"
                className="w-full bg-transparent border-0 resize-none text-on-surface placeholder:text-secondary-container focus:ring-0 font-body-lg text-body-lg p-0 focus:outline-none"
                placeholder="Describe your system…"
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={handleKeyDown}
              ></textarea>

              {/* Bottom Control Tray within Input */}
              <div className="mt-4 pt-3 border-t border-outline-variant flex items-center justify-between">
                {/* Keyboard Shortcut / Architectural Helper */}
                <div className="flex items-center gap-2 text-outline font-label-sm text-label-sm">
                  <span className="px-1.5 py-0.5 border border-outline-variant bg-surface font-label-sm text-label-sm">
                    RETURN ↵
                  </span>
                  <span>TO EXECUTE COMPILATION</span>
                </div>

                {/* Primary CTA Button (Solid Cadmium Terracotta) */}
                <button
                  id="submit-spec-btn"
                  type="button"
                  onClick={handleSubmit}
                  className="bg-primary-container hover:bg-[#E56846] text-[#141312] font-label-md text-label-md font-semibold px-6 py-3 rounded-none transition-colors duration-150 uppercase tracking-wider flex items-center gap-2 cursor-pointer shadow-[2px_2px_0px_#0A0908]"
                  style={{
                    background:
                      'linear-gradient(135deg, rgb(224, 98, 62) 0%, rgb(203, 82, 48) 100%)',
                  }}
                >
                  {isSynthesizing ? (
                    <>
                      <span>Synthesizing...</span>
                      <span className="material-symbols-outlined text-[16px] animate-spin" data-icon="sync">
                        sync
                      </span>
                    </>
                  ) : isInitialized ? (
                    <>
                      <span>Initialized</span>
                      <span className="material-symbols-outlined text-[16px]" data-icon="check">
                        check
                      </span>
                    </>
                  ) : (
                    <>
                      <span>Start designing</span>
                      <span
                        className="material-symbols-outlined text-[16px] leading-none"
                        data-icon="arrow_forward"
                      >
                        arrow_forward
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>

          {/* Curated Example Pill Buttons / Interactive Chips Section */}
          <div className="mt-[clamp(0.75rem,2vh,1.5rem)] flex flex-col items-center gap-2.5">
            <div className="flex items-center gap-3">
              <span className="h-px w-6 bg-outline-variant"></span>
              <span className="font-label-sm text-label-sm text-secondary tracking-wider uppercase">
                Or try an example
              </span>
              <span className="h-px w-6 bg-outline-variant"></span>
            </div>

            <div className="flex items-center gap-2.5">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => handlePopulate(ex.prompt)}
                  className="group bg-surface-container border border-outline-variant hover:border-secondary hover:bg-surface-container-high px-3.5 py-1.5 rounded-none transition-all duration-150 flex items-center gap-2 cursor-pointer"
                >
                  <span className="font-label-sm text-label-sm text-primary font-bold">
                    [{ex.id}]
                  </span>
                  <span className="font-label-md text-label-md text-secondary group-hover:text-on-surface">
                    {ex.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </>
  )
}
