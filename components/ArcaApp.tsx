'use client'

import { useCallback, useEffect } from 'react'
import { AppShell } from '@/components/shell'
import {
  OnboardingScreen1,
  OnboardingScreen2,
  OnboardingScreen3,
} from '@/components/onboarding'
import { SignInScreen } from '@/components/auth'
import { ArcaHome } from '@/components/home'
import { ArchitectureWorkspace } from '@/components/architecture'
import { ArcaStateProvider, useUiState, type AppScreen } from '@/state'
import { useSession } from '@/auth/client'

export type { AppScreen }

function ArcaAppContent({
  isAuthenticated,
  isPending,
}: {
  isAuthenticated: boolean
  isPending: boolean
}) {
  const {
    currentScreen,
    goToScreen1,
    goToScreen2,
    goToScreen3,
    goToSignIn,
    goToHome,
  } = useUiState()

  // Session-aware destination for onboarding completion or skip:
  // If valid session exists -> Arca Home.
  // If unauthenticated -> Google Sign-In.
  const handleSessionAwareDestination = useCallback(() => {
    if (isAuthenticated) {
      goToHome()
    } else {
      goToSignIn()
    }
  }, [isAuthenticated, goToHome, goToSignIn])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if user is typing in a textarea or input
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable)
      ) {
        return
      }

      if (e.key === 'Enter') {
        if (currentScreen === 'onboarding-1') {
          goToScreen2()
        } else if (currentScreen === 'onboarding-2') {
          goToScreen3()
        } else if (currentScreen === 'onboarding-3') {
          handleSessionAwareDestination()
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'Escape') {
        if (currentScreen === 'onboarding-2') {
          goToScreen1()
        } else if (currentScreen === 'onboarding-3') {
          goToScreen2()
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [currentScreen, goToScreen1, goToScreen2, goToScreen3, handleSessionAwareDestination])

  // Clean up ?auth=success query parameter if present post-OAuth
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search.includes('auth=success')) {
      window.history.replaceState({}, '', '/')
    }
  }, [])

  // Strict client-side route guard:
  // Unauthenticated users or pending sessions cannot view home or workspace
  if ((!isAuthenticated || isPending) && (currentScreen === 'home' || currentScreen === 'workspace')) {
    return (
      <AppShell>
        <SignInScreen />
      </AppShell>
    )
  }

  return (
    <AppShell>
      {currentScreen === 'onboarding-1' && (
        <OnboardingScreen1
          onContinue={goToScreen2}
          onSkip={handleSessionAwareDestination}
        />
      )}
      {currentScreen === 'onboarding-2' && (
        <OnboardingScreen2
          onContinue={goToScreen3}
          onBack={goToScreen1}
          onSkip={handleSessionAwareDestination}
        />
      )}
      {currentScreen === 'onboarding-3' && (
        <OnboardingScreen3
          onContinue={handleSessionAwareDestination}
          onBack={goToScreen2}
          onSkip={handleSessionAwareDestination}
        />
      )}
      {currentScreen === 'sign-in' && <SignInScreen />}
      {currentScreen === 'home' && <ArcaHome />}
      {currentScreen === 'workspace' && <ArchitectureWorkspace />}
    </AppShell>
  )
}

export function ArcaApp() {
  const { data: session, isPending } = useSession()

  // Determine initial screen:
  // Post-OAuth redirect with active session lands directly on 'home'.
  // All standard visits to '/' start with Onboarding Screen 1 regardless of session state.
  const isPostAuthRedirect =
    typeof window !== 'undefined' &&
    (window.location.search.includes('auth=success') ||
      window.location.search.includes('from=auth'))

  const initialScreen: AppScreen =
    isPostAuthRedirect && session ? 'home' : 'onboarding-1'

  return (
    <ArcaStateProvider initialScreen={initialScreen}>
      <ArcaAppContent
        isAuthenticated={Boolean(session)}
        isPending={isPending}
      />
    </ArcaStateProvider>
  )
}

export default ArcaApp
