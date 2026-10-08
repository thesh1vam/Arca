import type { ReactNode } from 'react'

export interface AppShellProps {
  children: ReactNode
}

export function AppShell({ children }: AppShellProps) {
  return (
    <div className="w-[100vw] h-[100dvh] max-w-[100vw] max-h-[100dvh] overflow-hidden bg-surface select-none p-0 m-0">
      <div className="w-full h-full max-h-[100dvh] bg-surface relative flex flex-col justify-between overflow-hidden">
        {children}
      </div>
    </div>
  )
}
