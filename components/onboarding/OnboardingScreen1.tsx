import { TopNavBar, Footer } from '@/components/shell'
import { PrimaryButton } from '@/components/shared'

export interface OnboardingScreen1Props {
  onContinue: () => void
  onSkip: () => void
}

export function OnboardingScreen1({ onContinue, onSkip }: OnboardingScreen1Props) {
  return (
    <>
      {/* Precision Blueprint Grid Intersections (Cad-Nodes) */}
      <div className="cad-cross top-[-4px] left-[-4px]"></div>
      <div className="cad-cross top-[-4px] right-[-4px]"></div>
      <div className="cad-cross bottom-[-4px] left-[-4px]"></div>
      <div className="cad-cross bottom-[-4px] right-[-4px]"></div>
      <div className="cad-cross top-14 left-[50%]"></div>
      <div className="cad-cross bottom-8 left-[50%]"></div>

      <TopNavBar step={1} totalSteps={3} onSkip={onSkip} />

      {/* Canvas Central Split Body (12-Column Architectural System) */}
      <div className="flex-1 w-full grid grid-cols-12 relative overflow-hidden min-h-0">
        {/* LEFT COLUMN: Editorial Rigor & Strategic Statement (Cols 1 - 6) */}
        <section className="col-span-6 flex flex-col justify-between p-[clamp(1.5rem,4vh,3rem)] pr-[clamp(1.5rem,4vw,4rem)] relative z-10 min-h-0">
          {/* Top Section Metadata Pin */}
          <div className="flex items-center space-x-3">
            <span className="font-label-sm text-label-sm text-outline tracking-widest uppercase">
              STAGE.01 // DIAGNOSIS
            </span>
            <div className="h-[1px] w-8 bg-outline-variant"></div>
          </div>

          {/* Primary Editorial Block */}
          <div className="my-auto space-y-[clamp(1rem,2.5vh,1.5rem)] max-w-[500px]">
            <h1 className="font-headline-lg text-[clamp(1.75rem,2.4vw,2.25rem)] text-on-surface tracking-tight leading-[1.12]">
              System design takes too much time.
            </h1>
            <p className="font-body-md text-[clamp(0.875rem,1.1vw,1rem)] text-secondary leading-relaxed max-w-[420px]">
              Turning a simple idea into a scalable system takes hours of careful decisions.
            </p>
          </div>

          {/* Primary Action Trigger & Stepper State */}
          <div className="flex items-center space-x-6 pt-4 shrink-0">
            <PrimaryButton onClick={onContinue}>
              Continue
            </PrimaryButton>
            <span className="font-label-sm text-label-sm text-outline tracking-wider">
              STEP [ 01 ] OF 03
            </span>
          </div>
        </section>

        {/* Vertical Continuous Architectural Hairline Divider */}
        <div className="absolute top-0 bottom-0 left-[50%] w-[1px] bg-outline-variant z-10 pointer-events-none"></div>

        {/* RIGHT COLUMN: Abstract System Node Friction / Disordered Architecture Visual (Cols 7 - 12) */}
        <section
          className="col-span-6 bg-surface-container-low relative flex items-center justify-center overflow-hidden min-h-0 p-4 md:p-8"
          style={{
            background:
              'radial-gradient(65% 65%, rgba(216, 90, 56, 0.035) 0%, rgba(28, 27, 26, 0) 70%), rgb(28, 27, 26)',
          }}
        >
          {/* Architectural Coordinate Stamp & Matrix Watermark */}
          <div className="absolute top-6 right-8 font-label-sm text-label-sm text-outline opacity-60 tracking-wider">
            NODE.ENTROPY // REF: 844-SYS
          </div>
          <div className="absolute bottom-6 left-8 font-label-sm text-label-sm text-outline opacity-40 tracking-wider">
            UNRESOLVED TOPOLOGY
          </div>

          {/* Disordered Architectural System Vector Visual */}
          <div className="relative w-full h-full max-w-[min(520px,100%)] max-h-[min(520px,100%)] aspect-square flex items-center justify-center">
            <svg
              className="w-full h-full object-contain"
              fill="none"
              viewBox="0 0 520 520"
              xmlns="http://www.w3.org/2000/svg"
            >
              {/* Background Static Plan Grid */}
              <defs>
                <pattern
                  height="40"
                  id="cad-grid"
                  patternUnits="userSpaceOnUse"
                  width="40"
                >
                  <path
                    d="M 40 0 L 0 0 0 40"
                    fill="none"
                    stroke="#211f1e"
                    strokeWidth="1"
                  ></path>
                </pattern>
                <linearGradient id="cad-accent-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#eb6845"></stop>
                  <stop offset="100%" stopColor="#b84324"></stop>
                </linearGradient>
                <linearGradient id="cad-wire-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#634c44"></stop>
                  <stop offset="100%" stopColor="#3e312d"></stop>
                </linearGradient>
                <radialGradient id="cad-node-grad" cx="40%" cy="40%" r="60%">
                  <stop offset="0%" stopColor="#ff9374"></stop>
                  <stop offset="100%" stopColor="#cb5230"></stop>
                </radialGradient>
              </defs>
              <rect
                fill="url(#cad-grid)"
                height="520"
                opacity="0.6"
                width="520"
              ></rect>

              {/* Hairline Primary Connection System */}
              <path
                d="M 70 260 L 170 260 L 220 180 L 310 180 L 390 120 L 460 120"
                stroke="#363433"
                strokeDasharray="2 2"
                strokeWidth="1"
              ></path>
              <path
                d="M 70 260 L 150 330 L 250 330 L 340 390 L 430 390"
                stroke="#363433"
                strokeDasharray="2 2"
                strokeWidth="1"
              ></path>

              {/* Conflicted / Misaligned Route Intersections */}
              <path
                d="M 170 260 L 250 330 L 220 180 L 340 390 L 310 180 L 430 390"
                stroke="#58423c"
                strokeWidth="1"
              ></path>
              <path
                d="M 150 330 L 190 220 L 280 290 L 390 120"
                stroke="#58423c"
                strokeWidth="1"
              ></path>

              {/* Tangled Loop & Complex Bypass */}
              <path
                d="M 220 180 Q 280 140, 310 240 T 260 360"
                opacity="0.85"
                stroke="url(#cad-accent-grad)"
                strokeWidth="1.25"
              ></path>
              <path
                d="M 190 220 C 130 150, 330 110, 360 210 S 230 270, 340 390"
                opacity="0.4"
                stroke="#ffb5a1"
                strokeWidth="1"
              ></path>
              <path
                d="M 280 290 L 310 240 L 420 260 L 460 120"
                stroke="#58423c"
                strokeWidth="1.25"
              ></path>
              <path
                d="M 220 180 L 420 260"
                stroke="#58423c"
                strokeDasharray="4 3"
                strokeWidth="1"
              ></path>

              {/* Tangled Cluster Overlap Zone */}
              <circle
                cx="270"
                cy="245"
                r="54"
                stroke="#58423c"
                strokeDasharray="2 4"
                strokeWidth="1"
              ></circle>
              <circle
                cx="270"
                cy="245"
                r="76"
                stroke="#363433"
                strokeWidth="0.75"
              ></circle>

              {/* Structural Nodes - Neutral / Inert */}
              <rect fill="#e6e1df" height="6" width="6" x="67" y="257"></rect>
              <circle cx="170" cy="260" fill="#cfc5bb" r="3.5"></circle>
              <circle cx="150" cy="330" fill="#cfc5bb" r="3.5"></circle>
              <circle cx="390" cy="120" fill="#cfc5bb" r="3"></circle>
              <circle cx="430" cy="390" fill="#cfc5bb" r="3"></circle>
              <circle cx="460" cy="120" fill="#cfc5bb" r="3.5"></circle>

              {/* Displaced Conflict Nodes */}
              <circle cx="220" cy="180" fill="#eb6845" r="4.5"></circle>
              <circle cx="250" cy="330" fill="#eb6845" r="4.5"></circle>
              <circle cx="310" cy="180" fill="#ffb5a1" r="4"></circle>
              <circle cx="340" cy="390" fill="#eb6845" r="4.5"></circle>
              <circle cx="310" cy="240" fill="url(#cad-node-grad)" r="5"></circle>

              {/* Fragmented Floating Sub-Nodes */}
              <rect fill="#ffb5a1" height="5" width="5" x="277" y="287"></rect>
              <rect fill="#cfc5bb" height="4" width="4" x="188" y="218"></rect>
              <circle cx="420" cy="260" fill="#58423c" r="4"></circle>
              <circle cx="360" cy="210" fill="#ffb5a1" r="3"></circle>

              {/* Optical Alignment Crosshairs */}
              <g transform="translate(310, 240)">
                <line stroke="#eb6845" strokeWidth="0.75" x1="-12" x2="12" y1="0" y2="0"></line>
                <line stroke="#eb6845" strokeWidth="0.75" x1="0" x2="0" y1="-12" y2="12"></line>
              </g>
              <g transform="translate(220, 180)">
                <line stroke="#a78a83" strokeWidth="0.5" x1="-8" x2="8" y1="0" y2="0"></line>
                <line stroke="#a78a83" strokeWidth="0.5" x1="0" x2="0" y1="-8" y2="8"></line>
              </g>
              <g transform="translate(250, 330)">
                <line stroke="#a78a83" strokeWidth="0.5" x1="-8" x2="8" y1="0" y2="0"></line>
                <line stroke="#a78a83" strokeWidth="0.5" x1="0" x2="0" y1="-8" y2="8"></line>
              </g>

              {/* Disconnection Gap Indicators */}
              <path d="M 216 176 L 224 184 M 224 176 L 216 184" stroke="#141312" strokeWidth="1.5"></path>
              <path d="M 306 236 L 314 244 M 314 236 L 306 244" stroke="#141312" strokeWidth="1.5"></path>
            </svg>

            {/* Architectural Dimensional Lead-Lines */}
            <div className="absolute -bottom-2 right-12 flex items-center space-x-2">
              <span className="h-[1px] w-12 bg-outline-variant"></span>
              <span className="font-label-sm text-label-sm text-outline">Δ_OVERHEAD: HIGH</span>
            </div>
          </div>
        </section>
      </div>

      <Footer />
    </>
  )
}
