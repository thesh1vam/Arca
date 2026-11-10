/**
 * Presentation and navigation UI state.
 *
 * Owns transient client-side UI concerns:
 * - Current application screen (onboarding progression, home, workspace)
 * - Active view modes (overview, canvas, spec)
 * - UI-only input drafts (prior to any domain compilation)
 *
 * NOTE: Onboarding progression is transient UI state and is strictly isolated
 * from future persistent workspace/domain state.
 */

export type AppScreen =
  | 'onboarding-1'
  | 'onboarding-2'
  | 'onboarding-3'
  | 'sign-in'
  | 'home'
  | 'workspace'

export type ActiveView = 'overview' | 'canvas' | 'spec' | 'split'

export interface UiState {
  readonly currentScreen: AppScreen
  readonly activeView: ActiveView
  readonly promptDraft: string
  readonly isNavDrawerOpen: boolean
}

export const initialUiState: UiState = {
  currentScreen: 'onboarding-1',
  activeView: 'overview',
  promptDraft: '',
  isNavDrawerOpen: false,
}
