import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface PrimaryButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  children: ReactNode
  showArrow?: boolean
}

export function PrimaryButton({
  children,
  showArrow = true,
  className = '',
  ...props
}: PrimaryButtonProps) {
  return (
    <button
      type="button"
      className={`group inline-flex items-center justify-between px-6 py-3.5 bg-primary-container hover:bg-[#e56846] transition-colors duration-150 text-[#141312] font-label-md text-label-md tracking-wider uppercase font-semibold cursor-pointer rounded-none border border-transparent shadow-[2px_2px_0px_#0A0908] ${className}`}
      style={{
        background: 'linear-gradient(135deg, rgb(224, 98, 62) 0%, rgb(203, 82, 48) 100%)',
      }}
      {...props}
    >
      <span>{children}</span>
      {showArrow && (
        <span
          className="material-symbols-outlined text-[16px] ml-4 transform group-hover:translate-x-0.5 transition-transform duration-150"
          data-icon="arrow_forward"
        >
          arrow_forward
        </span>
      )}
    </button>
  )
}
