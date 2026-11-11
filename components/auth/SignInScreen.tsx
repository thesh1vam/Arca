'use client'

/**
 * Arca Google Sign-In Screen (Phase 11.7.3)
 *
 * Implements the minimal, editorial, technical Google Sign-in screen for Arca,
 * strictly derived from the existing Google Stitch onboarding and Home design language.
 *
 * Visual hierarchy:
 * - Architectural hairline grid and CAD corner crosshairs
 * - Canonical TopNavBar and Footer framing
 * - Brutalist container with technical coordinate tags
 * - Prominent "Continue with Google" primary action with official Google G mark
 * - Unobtrusive privacy reassurance: "Your Google account is used to securely identify you."
 * - Integrated with Better Auth Google OAuth 2.0 flow
 */

import { useState } from 'react'
import { TopNavBar, Footer } from '@/components/shell'
import { signInWithGoogle } from '@/auth/client'

export interface SignInScreenProps {
  onSuccessRedirect?: string
}

function getInitialAuthError(): string | null {
  if (typeof window === 'undefined') return null
  const params = new URLSearchParams(window.location.search)
  const errorParam = params.get('error')
  if (!errorParam) return null
  if (errorParam === 'access_denied') {
    return 'Google sign-in was cancelled. Please try again when ready.'
  }
  return 'Google authentication could not be completed. Please try again.'
}

export function SignInScreen({ onSuccessRedirect = '/?auth=success' }: SignInScreenProps) {
  const [error, setError] = useState<string | null>(getInitialAuthError)
  const [isLoading, setIsLoading] = useState(false)

  const handleSignIn = async () => {
    try {
      setIsLoading(true)
      setError(null)
      const res = await signInWithGoogle(onSuccessRedirect)

      // Better Auth client returns { data, error } without throwing on HTTP error status
      if (res?.error) {
        const errorMsg =
          res.error.message ||
          res.error.statusText ||
          'Google authentication service unavailable. Please try again.'
        setError(errorMsg)
        setIsLoading(false)
        return
      }

      // If a valid authorization URL is provided, ensure browser navigation occurs
      if (res?.data?.url) {
        if (typeof window !== 'undefined') {
          window.location.href = res.data.url
        }
        return
      }

      // If neither redirect URL nor explicit error is returned
      setError('No authorization redirect received from authentication service.')
      setIsLoading(false)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to redirect to Google sign-in')
      setIsLoading(false)
    }
  }

  return (
    <div className="w-full h-full flex flex-col justify-between relative overflow-hidden bg-surface select-none min-h-0">
      {/* Background Blueprint Subtle Grid Overlay */}
      <div className="absolute inset-0 blueprint-grid pointer-events-none opacity-40"></div>
      <div
        className="absolute inset-0 pointer-events-none z-0"
        style={{
          background:
            'radial-gradient(65% 50% at 50% 48%, rgba(235, 104, 69, 0.04) 0%, transparent 70%)',
        }}
      ></div>

      {/* Structural Blueprint Grid Intersections (Cad-Nodes) */}
      <div className="cad-cross top-[-4px] left-[-4px]"></div>
      <div className="cad-cross top-[-4px] right-[-4px]"></div>
      <div className="cad-cross bottom-[-4px] left-[-4px]"></div>
      <div className="cad-cross bottom-[-4px] right-[-4px]"></div>

      {/* Architectural Corner Registration Coordinates */}
      <div className="absolute top-2 left-2 text-outline font-label-sm text-label-sm pointer-events-none z-20 hidden sm:block">
        + [AUTH.00]
      </div>
      <div className="absolute top-2 right-2 text-outline font-label-sm text-label-sm pointer-events-none z-20 hidden sm:block">
        [AUTH.01] +
      </div>
      <div className="absolute bottom-10 left-2 text-outline font-label-sm text-label-sm pointer-events-none z-20 hidden sm:block">
        + [AUTH.10]
      </div>
      <div className="absolute bottom-10 right-2 text-outline font-label-sm text-label-sm pointer-events-none z-20 hidden sm:block">
        [AUTH.11] +
      </div>

      {/* Canonical TopNavBar */}
      <TopNavBar isHome={false} />

      {/* MAIN CONTENT AREA */}
      <main className="flex-1 flex flex-col items-center justify-center px-4 sm:px-6 md:px-8 relative z-10 min-h-0 py-6 sm:py-10">
        {/* Technical Stage Pin */}
        <div className="flex items-center gap-3 sm:gap-4 mb-[clamp(0.75rem,2vh,1.5rem)] opacity-70">
          <span className="h-px w-6 sm:w-8 bg-outline-variant"></span>
          <span className="font-label-sm text-label-sm text-primary tracking-widest uppercase">
            STAGE.04 // ACCESS CONTROL
          </span>
          <span className="h-px w-6 sm:w-8 bg-outline-variant"></span>
        </div>

        {/* Editorial Headline & Brief */}
        <div className="text-center max-w-xl mb-[clamp(1rem,2.5vh,1.75rem)] px-2">
          <h1 className="font-headline-lg text-[clamp(1.85rem,3vw,2.5rem)] text-on-surface tracking-tight font-display leading-[1.15]">
            Welcome to Arca.
          </h1>
          <p className="font-body-md text-[clamp(0.875rem,1.1vw,1rem)] text-secondary mt-2.5 max-w-md mx-auto leading-relaxed">
            Sign in to explore, design, and understand system architectures.
          </p>
        </div>

        {/* Architectural Card Container */}
        <div className="w-full max-w-[460px] relative">
          {/* Card CAD Corner Accents */}
          <div className="absolute -top-1.5 -left-1.5 w-3 h-3 text-outline-variant font-label-sm select-none pointer-events-none">
            +
          </div>
          <div className="absolute -top-1.5 -right-1.5 w-3 h-3 text-outline-variant font-label-sm select-none pointer-events-none text-right">
            +
          </div>
          <div className="absolute -bottom-1.5 -left-1.5 w-3 h-3 text-outline-variant font-label-sm select-none pointer-events-none">
            +
          </div>
          <div className="absolute -bottom-1.5 -right-1.5 w-3 h-3 text-outline-variant font-label-sm select-none pointer-events-none text-right">
            +
          </div>

          <div
            className="bg-surface-container-low border border-outline-variant relative shadow-[4px_4px_0px_#0A0908]"
            style={{
              background: 'linear-gradient(rgb(33, 31, 30) 0%, rgb(24, 23, 22) 100%)',
            }}
          >
            {/* Technical Slot Header Bar */}
            <div className="flex items-center justify-between border-b border-outline-variant px-4 py-2.5 bg-surface-container">
              <div className="flex items-center gap-2">
                <span className="font-label-sm text-label-sm text-primary font-bold">
                  AUTH.SESSION
                </span>
                <span className="text-outline-variant font-label-sm text-label-sm">/</span>
                <span className="font-label-sm text-label-sm text-secondary">
                  IDENTITY GATE
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="font-label-sm text-label-sm text-secondary tracking-widest uppercase">
                  {isLoading ? 'HANDSHAKE' : 'STANDBY'}
                </span>
                <span
                  className={`w-1.5 h-1.5 rounded-none ${
                    isLoading ? 'bg-tertiary animate-pulse' : 'bg-primary'
                  }`}
                ></span>
              </div>
            </div>

            {/* Card Body */}
            <div className="p-6 sm:p-8">
              {/* Optional Error Alert */}
              {error && (
                <div
                  role="alert"
                  className="mb-6 p-3.5 border border-error bg-error-container/20 text-error font-label-sm text-label-sm flex items-start gap-2.5 rounded-none"
                >
                  <span className="material-symbols-outlined text-[16px] text-error shrink-0 mt-0.5">
                    warning
                  </span>
                  <div className="leading-snug">{error}</div>
                </div>
              )}

              {/* Primary Action Button: Continue with Google */}
              <button
                id="google-sign-in-button"
                type="button"
                onClick={handleSignIn}
                disabled={isLoading}
                className="w-full flex items-center justify-center gap-3.5 px-6 py-4 bg-[#1f1d1c] hover:bg-[#282624] active:bg-[#191817] border border-outline-variant hover:border-primary-container text-on-surface font-label-md text-label-md tracking-wider uppercase font-semibold cursor-pointer transition-all duration-150 shadow-[2px_2px_0px_#0A0908] active:translate-x-[1px] active:translate-y-[1px] disabled:opacity-60 disabled:cursor-wait rounded-none"
              >
                {isLoading ? (
                  <span className="inline-flex items-center gap-2">
                    <span className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin"></span>
                    <span>Redirecting to Google...</span>
                  </span>
                ) : (
                  <>
                    {/* Official Legitimate 4-Color Google G Vector Mark */}
                    <svg
                      className="w-4 h-4 shrink-0"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path
                        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                        fill="#4285F4"
                      />
                      <path
                        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        fill="#34A853"
                      />
                      <path
                        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                        fill="#FBBC05"
                      />
                      <path
                        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                        fill="#EA4335"
                      />
                    </svg>
                    <span>Continue with Google</span>
                  </>
                )}
              </button>

              {/* Privacy Reassurance Note */}
              <div className="mt-5 flex items-center justify-center gap-2 text-outline font-label-sm text-[11px] tracking-normal">
                <span className="material-symbols-outlined text-[13px] opacity-70">
                  lock
                </span>
                <span>Your Google account is used to securely identify you.</span>
              </div>

              {/* Protocol Spec Sub-Footer */}
              <div className="mt-6 pt-4 border-t border-outline-variant/60 flex items-center justify-between font-label-sm text-[10px] text-outline">
                <span className="uppercase tracking-wider">PROTOCOL: OAUTH 2.0 // PKCE</span>
                <span className="uppercase tracking-widest text-secondary font-mono">
                  S256
                </span>
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Canonical Footer */}
      <Footer />
    </div>
  )
}

export default SignInScreen
