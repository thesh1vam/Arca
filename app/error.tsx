'use client'

/**
 * Root Route Error Boundary (Phase 11.1 Pass 3)
 *
 * Catches unhandled React rendering exceptions in route segments under app/layout.
 * Provides user-facing recovery options (retry/reset) while preventing leakage
 * of internal exception details or provider stack traces.
 */

import { useEffect } from 'react'

export interface RootErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

export default function RootError({ error, reset }: RootErrorProps) {
  useEffect(() => {
    // Diagnostic logging without leaking sensitive internals
    console.error('[Arca ErrorBoundary] Uncaught rendering exception:', error.digest || error.message)
  }, [error])

  return (
    <div
      role="alert"
      className="w-full h-full min-h-[100dvh] flex flex-col items-center justify-center p-6 bg-surface text-on-surface blueprint-grid select-none"
    >
      <div className="w-full max-w-md bg-surface-container border border-outline-variant p-6 shadow-2xl relative">
        <div className="flex items-center gap-2 mb-3">
          <span className="material-symbols-outlined text-error text-[20px]" aria-hidden="true">
            warning
          </span>
          <h2 className="font-headline-sm text-headline-sm text-on-surface m-0 tracking-tight">
            Rendering Interrupted
          </h2>
        </div>

        <p className="font-body-md text-on-surface-variant text-sm mb-4 leading-relaxed">
          Arca encountered an unexpected issue while rendering this view. You can attempt to restore
          the current session or reload the application.
        </p>

        {error.digest && (
          <div className="mb-5 px-3 py-2 bg-surface-container-low border border-outline-variant text-[11px] font-mono text-outline">
            Error Reference: {error.digest}
          </div>
        )}

        <div className="flex items-center gap-3 mt-4">
          <button
            type="button"
            onClick={() => reset()}
            className="flex-1 px-4 py-2.5 bg-primary-container hover:bg-[#e56846] transition-colors duration-150 text-[#141312] font-label-md text-xs tracking-wider uppercase font-semibold cursor-pointer border border-transparent shadow-[2px_2px_0px_#0A0908]"
          >
            Try Again
          </button>
          <button
            type="button"
            onClick={() => {
              if (typeof window !== 'undefined') {
                window.location.href = '/'
              }
            }}
            className="px-4 py-2.5 bg-surface-container-high hover:bg-surface-variant transition-colors duration-150 text-on-surface font-label-md text-xs tracking-wider uppercase font-semibold cursor-pointer border border-outline-variant"
          >
            Reload
          </button>
        </div>
      </div>
    </div>
  )
}
