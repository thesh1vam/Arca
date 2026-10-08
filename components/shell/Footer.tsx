export function Footer() {
  return (
    <footer className="w-full h-8 px-gutter flex items-center justify-between border-t border-outline-variant font-label-sm text-label-sm text-secondary bg-surface-container-lowest select-none cursor-default z-20 shrink-0">
      <div className="flex items-center space-x-3">
        <span className="text-secondary tracking-wider uppercase">
          ARCA // 1440x810.CANONICAL // SYS.COORD: 37.7749° N, 122.4194° W
        </span>
      </div>
      <div className="flex items-center space-x-6">
        <div className="flex items-center space-x-2">
          <span className="w-1.5 h-1.5 rounded-full bg-tertiary inline-block animate-pulse"></span>
          <span className="text-primary hover:text-on-surface transition-colors duration-150">
            STATUS: OPERATIONAL
          </span>
        </div>
        <div className="h-3 w-[1px] bg-outline-variant"></div>
        <span className="text-secondary hover:text-on-surface transition-colors duration-150 tracking-widest">
          V.0.4.1
        </span>
      </div>
    </footer>
  )
}
