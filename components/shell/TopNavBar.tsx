export interface TopNavBarProps {
  step?: 1 | 2 | 3
  totalSteps?: number
  onSkip?: () => void
  isHome?: boolean
}

export function TopNavBar({
  step,
  totalSteps = 3,
  onSkip,
  isHome = false,
}: TopNavBarProps) {
  return (
    <header className="w-full h-14 px-gutter flex items-center justify-between border-b border-outline-variant bg-surface select-none z-20 shrink-0">
      {/* Brand Anchor */}
      <div className="flex items-center space-x-6">
        <span className="font-display text-headline-sm tracking-tight text-on-surface uppercase font-bold">
          ARCA
        </span>
        <div className="w-[1px] h-4 bg-outline-variant"></div>
        <span className="font-label-md text-label-md text-secondary tracking-wider">
          Systems, by design.
        </span>
      </div>

      {/* Trailing Stepper & Actions (Onboarding Only) */}
      {!isHome && step !== undefined && (
        <div className="flex items-center space-x-8">
          <div className="flex items-center space-x-2">
            <span className="inline-block w-1.5 h-1.5 bg-primary-container"></span>
            <span className="font-label-md text-label-md text-on-surface tracking-wider">
              {String(step).padStart(2, '0')} / {String(totalSteps).padStart(2, '0')}
            </span>
          </div>
          {onSkip && (
            <>
              <div className="w-[1px] h-4 bg-outline-variant"></div>
              <button
                type="button"
                onClick={onSkip}
                className="font-label-md text-label-md text-secondary hover:text-primary transition-colors duration-150 cursor-pointer tracking-wider"
              >
                Skip
              </button>
            </>
          )}
        </div>
      )}
    </header>
  )
}
