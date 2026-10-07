'use client'

import { useEffect, useState } from 'react'
import { AppShell } from './AppShell'
import { OnboardingScreen1 } from './OnboardingScreen1'
import { OnboardingScreen2 } from './OnboardingScreen2'
import { OnboardingScreen3 } from './OnboardingScreen3'
import { ArcaHome } from './ArcaHome'

export type AppScreen = 'onboarding-1' | 'onboarding-2' | 'onboarding-3' | 'home'

export function ArcaApp() {
  const [currentScreen, setCurrentScreen] = useState<AppScreen>('onboarding-1')

  const goToScreen1 = () => setCurrentScreen('onboarding-1')
  const goToScreen2 = () => setCurrentScreen('onboarding-2')
  const goToScreen3 = () => setCurrentScreen('onboarding-3')
  const goToHome = () => setCurrentScreen('home')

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
  }, [currentScreen])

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
    </AppShell>
  )
}

export default ArcaApp
