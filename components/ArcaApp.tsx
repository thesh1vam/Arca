'use client'

import { useEffect } from 'react'
import { AppShell } from '@/components/shell'
import {
  OnboardingScreen1,
  OnboardingScreen2,
  OnboardingScreen3,
} from '@/components/onboarding'
import { ArcaHome } from '@/components/home'
import { ArchitectureWorkspace } from '@/components/architecture'
import { ArcaStateProvider, useUiState, type AppScreen } from '@/state'

export type { AppScreen }

function ArcaAppContent() {
  const {
    currentScreen,
    goToScreen1,
    goToScreen2,
    goToScreen3,
    goToHome,
  } = useUiState()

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
          goToHome()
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
  }, [currentScreen, goToScreen1, goToScreen2, goToScreen3, goToHome])

  return (
    <AppShell>
      {currentScreen === 'onboarding-1' && (
        <OnboardingScreen1 onContinue={goToScreen2} onSkip={goToHome} />
      )}
      {currentScreen === 'onboarding-2' && (
        <OnboardingScreen2
          onContinue={goToScreen3}
          onBack={goToScreen1}
          onSkip={goToHome}
        />
      )}
      {currentScreen === 'onboarding-3' && (
        <OnboardingScreen3
          onContinue={goToHome}
          onBack={goToScreen2}
          onSkip={goToHome}
        />
      )}
      {currentScreen === 'home' && <ArcaHome />}
      {currentScreen === 'workspace' && <ArchitectureWorkspace />}
    </AppShell>
  )
}

export function ArcaApp() {
  return (
    <ArcaStateProvider>
      <ArcaAppContent />
    </ArcaStateProvider>
  )
}

export default ArcaApp

