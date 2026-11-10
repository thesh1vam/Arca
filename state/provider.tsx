'use client'

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { RequestState } from './request'
import {
  initialUiState,
  type ActiveView,
  type AppScreen,
  type UiState,
} from './ui'
import {
  initialRequirementsState,
  type RequirementsState,
} from './requirements'
import {
  initialArchitectureState,
  type ArchitectureState,
} from './architecture'
import type { Requirements, Architecture } from '@/domain'
import {
  initialSelectedComponentState,
  type SelectedComponentState,
} from './selection'
import {
  initialQaState,
  type QaMessage,
  type QaState,
} from './qa'

// ============================================================================
// 1. UI STATE CONTEXT
// ============================================================================

export interface UiContextValue extends UiState {
  setScreen: (screen: AppScreen) => void
  goToScreen1: () => void
  goToScreen2: () => void
  goToScreen3: () => void
  goToSignIn: () => void
  goToHome: () => void
  goToWorkspace: () => void
  setActiveView: (view: ActiveView) => void
  setPromptDraft: (draft: string) => void
  setNavDrawerOpen: (open: boolean) => void
}

const UiContext = createContext<UiContextValue | null>(null)

export function UiProvider({
  children,
  initialScreen,
}: {
  children: ReactNode
  initialScreen?: AppScreen
}) {
  const [state, setState] = useState<UiState>(() => ({
    ...initialUiState,
    currentScreen: initialScreen ?? initialUiState.currentScreen,
  }))

  const setScreen = useCallback((screen: AppScreen) => {
    setState((prev) => ({ ...prev, currentScreen: screen }))
  }, [])

  const goToScreen1 = useCallback(() => setScreen('onboarding-1'), [setScreen])
  const goToScreen2 = useCallback(() => setScreen('onboarding-2'), [setScreen])
  const goToScreen3 = useCallback(() => setScreen('onboarding-3'), [setScreen])
  const goToSignIn = useCallback(() => setScreen('sign-in'), [setScreen])
  const goToHome = useCallback(() => setScreen('home'), [setScreen])
  const goToWorkspace = useCallback(() => setScreen('workspace'), [setScreen])

  const setActiveView = useCallback((view: ActiveView) => {
    setState((prev) => ({ ...prev, activeView: view }))
  }, [])

  const setPromptDraft = useCallback((draft: string) => {
    setState((prev) => ({ ...prev, promptDraft: draft }))
  }, [])

  const setNavDrawerOpen = useCallback((open: boolean) => {
    setState((prev) => ({ ...prev, isNavDrawerOpen: open }))
  }, [])

  const value = useMemo<UiContextValue>(
    () => ({
      ...state,
      setScreen,
      goToScreen1,
      goToScreen2,
      goToScreen3,
      goToSignIn,
      goToHome,
      goToWorkspace,
      setActiveView,
      setPromptDraft,
      setNavDrawerOpen,
    }),
    [
      state,
      setScreen,
      goToScreen1,
      goToScreen2,
      goToScreen3,
      goToSignIn,
      goToHome,
      goToWorkspace,
      setActiveView,
      setPromptDraft,
      setNavDrawerOpen,
    ]
  )

  return <UiContext.Provider value={value}>{children}</UiContext.Provider>
}

export function useUiState(): UiContextValue {
  const context = useContext(UiContext)
  if (!context) {
    throw new Error('useUiState must be used within an ArcaStateProvider or UiProvider')
  }
  return context
}

// ============================================================================
// 2. REQUIREMENTS STATE CONTEXT
// ============================================================================

export interface RequirementsContextValue extends RequirementsState {
  setRequirements: (requirements: Requirements | null) => void
  clearRequirements: () => void
  setRequirementsRequest: (request: RequestState) => void
}

const RequirementsContext = createContext<RequirementsContextValue | null>(null)

export function RequirementsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<RequirementsState>(initialRequirementsState)

  const setRequirements = useCallback((requirements: Requirements | null) => {
    setState((prev) => ({
      ...prev,
      requirements,
      hasRequirements: requirements !== null,
    }))
  }, [])

  const clearRequirements = useCallback(() => {
    setState((prev) => ({
      ...prev,
      requirements: null,
      hasRequirements: false,
    }))
  }, [])

  const setRequirementsRequest = useCallback((request: RequestState) => {
    setState((prev) => ({ ...prev, request }))
  }, [])

  const value = useMemo<RequirementsContextValue>(
    () => ({
      ...state,
      setRequirements,
      clearRequirements,
      setRequirementsRequest,
    }),
    [state, setRequirements, clearRequirements, setRequirementsRequest]
  )

  return (
    <RequirementsContext.Provider value={value}>
      {children}
    </RequirementsContext.Provider>
  )
}

export function useRequirementsState(): RequirementsContextValue {
  const context = useContext(RequirementsContext)
  if (!context) {
    throw new Error(
      'useRequirementsState must be used within an ArcaStateProvider or RequirementsProvider'
    )
  }
  return context
}

// ============================================================================
// 3. ARCHITECTURE STATE CONTEXT
// ============================================================================

export interface ArchitectureContextValue extends ArchitectureState {
  setArchitecture: (architecture: Architecture | null) => void
  clearArchitecture: () => void
  setGenerationRequest: (request: RequestState) => void
}

const ArchitectureContext = createContext<ArchitectureContextValue | null>(null)

export function ArchitectureProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ArchitectureState>(initialArchitectureState)

  const setArchitecture = useCallback((architecture: Architecture | null) => {
    setState((prev) => ({
      ...prev,
      architecture,
      hasArchitecture: architecture !== null,
    }))
  }, [])

  const clearArchitecture = useCallback(() => {
    setState((prev) => ({
      ...prev,
      architecture: null,
      hasArchitecture: false,
    }))
  }, [])

  const setGenerationRequest = useCallback((generationRequest: RequestState) => {
    setState((prev) => ({ ...prev, generationRequest }))
  }, [])

  const value = useMemo<ArchitectureContextValue>(
    () => ({
      ...state,
      setArchitecture,
      clearArchitecture,
      setGenerationRequest,
    }),
    [state, setArchitecture, clearArchitecture, setGenerationRequest]
  )

  return (
    <ArchitectureContext.Provider value={value}>
      {children}
    </ArchitectureContext.Provider>
  )
}

export function useArchitectureState(): ArchitectureContextValue {
  const context = useContext(ArchitectureContext)
  if (!context) {
    throw new Error(
      'useArchitectureState must be used within an ArcaStateProvider or ArchitectureProvider'
    )
  }
  return context
}

// ============================================================================
// 4. SELECTED COMPONENT STATE CONTEXT
// ============================================================================

export interface SelectedComponentContextValue extends SelectedComponentState {
  setSelectedComponentId: (id: string | null) => void
  clearSelectedComponent: () => void
}

const SelectionContext = createContext<SelectedComponentContextValue | null>(null)

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SelectedComponentState>(
    initialSelectedComponentState
  )

  const setSelectedComponentId = useCallback((selectedComponentId: string | null) => {
    setState({ selectedComponentId })
  }, [])

  const clearSelectedComponent = useCallback(() => {
    setState({ selectedComponentId: null })
  }, [])

  const value = useMemo<SelectedComponentContextValue>(
    () => ({
      ...state,
      setSelectedComponentId,
      clearSelectedComponent,
    }),
    [state, setSelectedComponentId, clearSelectedComponent]
  )

  return (
    <SelectionContext.Provider value={value}>
      {children}
    </SelectionContext.Provider>
  )
}

export function useSelectionState(): SelectedComponentContextValue {
  const context = useContext(SelectionContext)
  if (!context) {
    throw new Error(
      'useSelectionState must be used within an ArcaStateProvider or SelectionProvider'
    )
  }
  return context
}

// ============================================================================
// 5. Q&A STATE CONTEXT
// ============================================================================

export interface QaContextValue extends QaState {
  setCurrentQuestion: (question: string) => void
  addMessage: (message: Omit<QaMessage, 'id' | 'createdAt'>) => void
  clearMessages: () => void
  setQaRequest: (request: RequestState) => void
}

const QaContext = createContext<QaContextValue | null>(null)

export function QaProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<QaState>(initialQaState)

  const setCurrentQuestion = useCallback((currentQuestion: string) => {
    setState((prev) => ({ ...prev, currentQuestion }))
  }, [])

  const addMessage = useCallback((msg: Omit<QaMessage, 'id' | 'createdAt'>) => {
    const newMessage: QaMessage = {
      ...msg,
      id: `msg-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      createdAt: Date.now(),
    }
    setState((prev) => ({
      ...prev,
      messages: [...prev.messages, newMessage],
    }))
  }, [])

  const clearMessages = useCallback(() => {
    setState((prev) => ({ ...prev, messages: [] }))
  }, [])

  const setQaRequest = useCallback((request: RequestState) => {
    setState((prev) => ({ ...prev, request }))
  }, [])

  const value = useMemo<QaContextValue>(
    () => ({
      ...state,
      setCurrentQuestion,
      addMessage,
      clearMessages,
      setQaRequest,
    }),
    [state, setCurrentQuestion, addMessage, clearMessages, setQaRequest]
  )

  return <QaContext.Provider value={value}>{children}</QaContext.Provider>
}

export function useQaState(): QaContextValue {
  const context = useContext(QaContext)
  if (!context) {
    throw new Error('useQaState must be used within an ArcaStateProvider or QaProvider')
  }
  return context
}

// ============================================================================
// COMPOSED ROOT STATE PROVIDER
// ============================================================================

export function ArcaStateProvider({
  children,
  initialScreen,
}: {
  children: ReactNode
  initialScreen?: AppScreen
}) {
  return (
    <UiProvider initialScreen={initialScreen}>
      <RequirementsProvider>
        <ArchitectureProvider>
          <SelectionProvider>
            <QaProvider>{children}</QaProvider>
          </SelectionProvider>
        </ArchitectureProvider>
      </RequirementsProvider>
    </UiProvider>
  )
}
