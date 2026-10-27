'use client'

/**
 * Global Root Error Boundary (Phase 11.1 Pass 3)
 *
 * Catches unhandled errors that occur in the root app/layout itself.
 * In Next.js App Router, global-error replaces the root layout and must define its own <html> and <body>.
 * Prevents leakage of internal exception details while offering safe recovery actions.
 */

import { useEffect } from 'react'

export interface GlobalErrorProps {
  readonly error: Error & { digest?: string }
  readonly reset: () => void
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  useEffect(() => {
    // Diagnostic logging without leaking sensitive internals
    console.error('[Arca GlobalErrorBoundary] Root layout exception:', error.digest || error.message)
  }, [error])

  return (
    <html lang="en" className="dark">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@400;500;600;700&family=Syne:wght@600;700;800&display=swap"
          rel="stylesheet"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="w-full h-full min-h-[100dvh] m-0 p-0 overflow-hidden bg-surface text-on-surface antialiased select-none font-body-md flex items-center justify-center">
        <div
          role="alert"
          className="w-full max-w-md bg-surface-container border border-outline-variant p-6 shadow-2xl m-4"
        >
          <div className="flex items-center gap-2 mb-3">
            <span className="material-symbols-outlined text-error text-[20px]" aria-hidden="true">
              error
            </span>
            <h1 className="font-headline-sm text-headline-sm text-on-surface m-0 tracking-tight">
              Application Error
            </h1>
          </div>

          <p className="font-body-md text-on-surface-variant text-sm mb-4 leading-relaxed">
            A critical root application error occurred. You can attempt to recover the session or reload
            the page.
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
                  window.location.reload()
                }
              }}
              className="px-4 py-2.5 bg-surface-container-high hover:bg-surface-variant transition-colors duration-150 text-on-surface font-label-md text-xs tracking-wider uppercase font-semibold cursor-pointer border border-outline-variant"
            >
              Reload Page
            </button>
          </div>
        </div>
      </body>
    </html>
  )
}
