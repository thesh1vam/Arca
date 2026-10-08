import { TopNavBar, Footer } from '@/components/shell'
import { PrimaryButton } from '@/components/shared'

export interface OnboardingScreen2Props {
  onContinue: () => void
  onBack: () => void
  onSkip: () => void
}

export function OnboardingScreen2({
  onContinue,
  onBack,
  onSkip,
}: OnboardingScreen2Props) {
  return (
    <>
      <TopNavBar step={2} totalSteps={3} onSkip={onSkip} />

      {/* Main Canvas Content: 12-Column Division */}
      <div className="w-full flex-1 grid grid-cols-12 relative overflow-hidden min-h-0">
        {/* Architectural Grid Markings (Subtle CAD Crosshairs) */}
        <div className="absolute top-0 left-5/12 -translate-x-1/2 -translate-y-1/2 text-outline-variant font-label-sm select-none pointer-events-none z-10">
          +
        </div>
        <div className="absolute bottom-0 left-5/12 -translate-x-1/2 translate-y-1/2 text-outline-variant font-label-sm select-none pointer-events-none z-10">
          +
        </div>

        {/* Left Column: Editorial Content (5 Columns) */}
        <section className="col-span-5 border-r border-outline-variant flex flex-col justify-between p-[clamp(1.5rem,4vh,3rem)] pr-[clamp(1.5rem,4vw,4rem)] relative z-10 bg-surface min-h-0">
          {/* Section Header Index */}
          <div className="flex items-center justify-between">
            <span className="font-label-sm text-label-sm text-secondary uppercase tracking-widest">
              ONBOARDING // STAGE.02
            </span>
            <span className="font-label-sm text-label-sm text-primary">
              TRANSFORMATION
            </span>
          </div>

          {/* Headline & Brief Anchor */}
          <div className="space-y-[clamp(1rem,2.5vh,1.5rem)] my-auto max-w-[460px]">
            <h1 className="font-headline-lg text-[clamp(1.75rem,2.4vw,2.25rem)] text-on-surface tracking-tight">
              Think clearly. Design better systems, faster.
            </h1>
            <p className="font-body-md text-[clamp(0.875rem,1.1vw,1rem)] text-secondary leading-relaxed">
              Arca brings structure to your thinking, helping you reason through architecture with clarity.
            </p>
            <div className="pt-2 md:pt-4 flex items-center space-x-4">
              <div className="flex items-center space-x-2 border border-outline-variant px-3 py-1.5 bg-surface-container-low">
                <span className="w-1.5 h-1.5 bg-primary"></span>
                <span className="font-label-sm text-label-sm text-secondary">
                  STRUCTURAL REASONING
                </span>
              </div>
              <div className="flex items-center space-x-2 border border-outline-variant px-3 py-1.5 bg-surface-container-low">
                <span className="w-1.5 h-1.5 bg-outline"></span>
                <span className="font-label-sm text-label-sm text-secondary">
                  DETERMINISTIC FLOW
                </span>
              </div>
            </div>
          </div>

          {/* Primary Action */}
          <div className="pt-4 md:pt-6 border-t border-outline-variant flex items-center justify-between shrink-0">
            <div className="flex items-center space-x-3">
              <button
                type="button"
                onClick={onBack}
                className="border border-outline-variant hover:border-secondary px-5 py-3.5 bg-surface-container-low font-label-md text-label-md text-secondary hover:text-on-surface uppercase tracking-wider transition-colors duration-150 cursor-pointer rounded-none"
              >
                Back
              </button>
              <PrimaryButton onClick={onContinue}>
                Continue
              </PrimaryButton>
            </div>
            <span className="font-label-sm text-label-sm text-secondary tracking-widest">
              STEP [02 / 03]
            </span>
          </div>
        </section>

        {/* Right Column: Abstract Geometric Composition (7 Columns) */}
        <section className="col-span-7 bg-surface-container-lowest relative flex items-center justify-center overflow-hidden p-4 md:p-6 lg:p-space-xl min-h-0">
          {/* Subtle CAD Background Lines */}
          <div className="absolute inset-0 pointer-events-none opacity-20">
            <div
              className="w-full h-full"
              style={{
                backgroundImage:
                  'linear-gradient(to right, #58423c 1px, transparent 1px), linear-gradient(to bottom, #58423c 1px, transparent 1px)',
                backgroundSize: '48px 48px',
              }}
            ></div>
          </div>

          {/* System Matrix Container */}
          <div
            className="relative w-full h-full max-h-[580px] border border-outline-variant bg-surface p-4 md:p-6 lg:p-8 flex flex-col justify-between shadow-2xl min-h-0"
            style={{
              backgroundImage:
                'radial-gradient(circle at 72% 50%, rgba(216, 90, 56, 0.035) 0%, rgba(20, 19, 18, 0) 65%)',
            }}
          >
            {/* Diagram Blueprint Header */}
            <div className="flex items-center justify-between border-b border-outline-variant pb-3 shrink-0">
              <div className="flex items-center space-x-3">
                <span className="w-2 h-2 bg-primary"></span>
                <span className="font-label-sm text-label-sm text-on-surface tracking-wider">
                  FIG 2.1 — ENTROPY RESOLUTION TO DETERMINISTIC LATTICE
                </span>
              </div>
              <span className="font-label-sm text-label-sm text-secondary tracking-widest">
                MOD.02 // ARCH
              </span>
            </div>

            {/* Vector Visual: Chaos resolving into Orthogonal Matrix */}
            <div className="relative w-full flex-1 my-2 md:my-4 flex items-center justify-center min-h-0">
              <svg
                className="w-full h-full max-h-[420px] object-contain"
                fill="none"
                viewBox="0 0 720 400"
                xmlns="http://www.w3.org/2000/svg"
              >
                <defs>
                  <linearGradient id="grad-entropy-lattice-1" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#6b635b"></stop>
                    <stop offset="100%" stopColor="#d85a38"></stop>
                  </linearGradient>
                  <linearGradient id="grad-entropy-lattice-2" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#58423c"></stop>
                    <stop offset="100%" stopColor="#eb6845"></stop>
                  </linearGradient>
                  <linearGradient id="grad-node-accent" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#f2724f"></stop>
                    <stop offset="100%" stopColor="#cb5230"></stop>
                  </linearGradient>
                  <linearGradient id="grad-flow-bus" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#eb6845"></stop>
                    <stop offset="60%" stopColor="#d85a38"></stop>
                    <stop offset="100%" stopColor="#ffb5a1"></stop>
                  </linearGradient>
                </defs>

                {/* Subtle Background Divider */}
                <line
                  stroke="#58423c"
                  strokeDasharray="2 4"
                  strokeWidth="1"
                  x1="360"
                  x2="360"
                  y1="20"
                  y2="380"
                ></line>

                {/* LEFT REGION: Entropic & Scattered Architectural Nodes */}
                <path
                  d="M 60 90 Q 140 210, 200 130 T 320 180"
                  fill="none"
                  stroke="#58423c"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 90 280 Q 160 80, 240 230 T 340 190"
                  fill="none"
                  stroke="#58423c"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 80 180 C 130 330, 220 50, 310 240"
                  fill="none"
                  stroke="#58423c"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 120 70 Q 210 260, 330 110"
                  fill="none"
                  stroke="#58423c"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 70 320 C 180 340, 190 190, 330 260"
                  fill="none"
                  stroke="#58423c"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 160 340 Q 270 290, 350 200"
                  fill="none"
                  stroke="#58423c"
                  strokeDasharray="4 2"
                  strokeWidth="1"
                ></path>

                {/* Transition Vectors leading across center axis */}
                <path
                  d="M 320 180 C 350 180, 380 130, 420 130"
                  fill="none"
                  stroke="url(#grad-entropy-lattice-1)"
                  strokeWidth="1.25"
                ></path>
                <path
                  d="M 340 190 C 370 190, 390 200, 420 200"
                  fill="none"
                  stroke="url(#grad-entropy-lattice-1)"
                  strokeWidth="1.25"
                ></path>
                <path
                  d="M 310 240 C 350 240, 380 270, 420 270"
                  fill="none"
                  stroke="url(#grad-entropy-lattice-2)"
                  strokeWidth="1.25"
                ></path>
                <path
                  d="M 330 110 C 360 110, 390 130, 420 130"
                  fill="none"
                  stroke="#ffb5a1"
                  strokeDasharray="2 2"
                  strokeWidth="1"
                ></path>
                <path
                  d="M 330 260 C 370 260, 390 270, 420 270"
                  fill="none"
                  stroke="#ffb5a1"
                  strokeDasharray="2 2"
                  strokeWidth="1"
                ></path>

                {/* Scattered Nodes */}
                <rect
                  fill="#1c1b1a"
                  height="8"
                  stroke="#a78a83"
                  strokeWidth="1"
                  transform="rotate(18 60 90)"
                  width="8"
                  x="56"
                  y="86"
                ></rect>
                <rect
                  fill="#141312"
                  height="8"
                  stroke="#58423c"
                  strokeWidth="1"
                  transform="rotate(-25 90 280)"
                  width="8"
                  x="86"
                  y="276"
                ></rect>
                <rect
                  fill="#141312"
                  height="8"
                  stroke="#58423c"
                  strokeWidth="1"
                  transform="rotate(40 120 70)"
                  width="8"
                  x="116"
                  y="66"
                ></rect>
                <rect
                  fill="#1c1b1a"
                  height="8"
                  stroke="#a78a83"
                  strokeWidth="1"
                  transform="rotate(-15 80 180)"
                  width="8"
                  x="76"
                  y="176"
                ></rect>
                <rect
                  fill="#141312"
                  height="8"
                  stroke="#58423c"
                  strokeWidth="1"
                  transform="rotate(32 200 130)"
                  width="8"
                  x="196"
                  y="126"
                ></rect>
                <rect
                  fill="#1c1b1a"
                  height="8"
                  stroke="#a78a83"
                  strokeWidth="1"
                  transform="rotate(-20 240 230)"
                  width="8"
                  x="236"
                  y="226"
                ></rect>
                <rect
                  fill="#141312"
                  height="8"
                  stroke="#58423c"
                  strokeWidth="1"
                  transform="rotate(12 160 340)"
                  width="8"
                  x="156"
                  y="336"
                ></rect>
                <rect
                  fill="#141312"
                  height="8"
                  stroke="#58423c"
                  strokeWidth="1"
                  transform="rotate(-35 70 320)"
                  width="8"
                  x="66"
                  y="316"
                ></rect>
                <circle cx="210" cy="255" fill="#58423c" r="3"></circle>
                <circle cx="140" cy="190" fill="#58423c" r="3"></circle>
                <circle cx="280" cy="90" fill="#a78a83" r="3"></circle>
                <circle cx="170" cy="110" fill="#58423c" r="3"></circle>

                {/* Transition Nexus Points */}
                <rect fill="#1c1b1a" height="8" stroke="#eb6845" strokeWidth="1" width="8" x="316" y="176"></rect>
                <rect fill="#1c1b1a" height="8" stroke="#eb6845" strokeWidth="1" width="8" x="336" y="186"></rect>
                <rect fill="#1c1b1a" height="8" stroke="#eb6845" strokeWidth="1" width="8" x="306" y="236"></rect>

                {/* RIGHT REGION: Disciplined, Orthogonal Lattice & Architectural Matrix */}
                <line stroke="#58423c" strokeWidth="1" x1="420" x2="680" y1="130" y2="130"></line>
                <line stroke="#58423c" strokeWidth="1" x1="420" x2="680" y1="200" y2="200"></line>
                <line stroke="#58423c" strokeWidth="1" x1="420" x2="680" y1="270" y2="270"></line>

                <line stroke="#58423c" strokeWidth="1" x1="420" x2="420" y1="90" y2="310"></line>
                <line stroke="#58423c" strokeWidth="1" x1="500" x2="500" y1="90" y2="310"></line>
                <line stroke="#58423c" strokeWidth="1" x1="580" x2="580" y1="90" y2="310"></line>
                <line stroke="#58423c" strokeWidth="1" x1="660" x2="660" y1="90" y2="310"></line>

                {/* Precision Flow Channels & Bus Lines */}
                <line stroke="url(#grad-flow-bus)" strokeWidth="1.5" x1="420" x2="660" y1="200" y2="200"></line>
                <line stroke="#eb6845" strokeWidth="1.5" x1="500" x2="500" y1="130" y2="270"></line>
                <line stroke="#ffb5a1" strokeWidth="1.5" x1="580" x2="660" y1="130" y2="130"></line>

                {/* Column 1 (X=420) */}
                <rect fill="#141312" height="10" stroke="#a78a83" strokeWidth="1" width="10" x="415" y="125"></rect>
                <rect fill="url(#grad-node-accent)" height="12" stroke="#eb6845" strokeWidth="1.5" width="12" x="414" y="194"></rect>
                <rect fill="#141312" height="10" stroke="#a78a83" strokeWidth="1" width="10" x="415" y="265"></rect>

                {/* Column 2 (X=500) */}
                <rect fill="#1c1b1a" height="12" stroke="#eb6845" strokeWidth="1.5" width="12" x="494" y="124"></rect>
                <rect fill="#e6e1df" height="10" stroke="#e6e1df" strokeWidth="1" width="10" x="495" y="195"></rect>
                <rect fill="#1c1b1a" height="12" stroke="#eb6845" strokeWidth="1.5" width="12" x="494" y="264"></rect>

                {/* Column 3 (X=580) */}
                <rect fill="#ffb5a1" height="10" stroke="#ffb5a1" strokeWidth="1.5" width="10" x="575" y="125"></rect>
                <rect fill="#141312" height="10" stroke="#a78a83" strokeWidth="1" width="10" x="575" y="195"></rect>
                <rect fill="#141312" height="10" stroke="#a78a83" strokeWidth="1" width="10" x="575" y="265"></rect>

                {/* Column 4 (X=660) */}
                <rect fill="#141312" height="10" stroke="#ffb5a1" strokeWidth="1.5" width="10" x="655" y="125"></rect>
                <rect fill="url(#grad-node-accent)" height="12" stroke="#eb6845" strokeWidth="1.5" width="12" x="654" y="194"></rect>
                <rect fill="#141312" height="10" stroke="#a78a83" strokeWidth="1" width="10" x="655" y="265"></rect>

                {/* Coordinate Markers & Labels */}
                <text fill="#58423c" fontFamily="JetBrains Mono" fontSize="9" letterSpacing="0.08em" x="60" y="365">
                  ENTROPY: UNSTRUCTURED
                </text>
                <text fill="#eb6845" fontFamily="JetBrains Mono" fontSize="9" letterSpacing="0.08em" x="500" y="365">
                  SYNTAX: DETERMINISTIC MATRIX
                </text>
                <text fill="#a78a83" fontFamily="JetBrains Mono" fontSize="8" x="420" y="80">L1</text>
                <text fill="#a78a83" fontFamily="JetBrains Mono" fontSize="8" x="500" y="80">L2</text>
                <text fill="#a78a83" fontFamily="JetBrains Mono" fontSize="8" x="580" y="80">L3</text>
                <text fill="#a78a83" fontFamily="JetBrains Mono" fontSize="8" x="660" y="80">L4</text>
              </svg>
            </div>

            {/* Bottom Structural Coordinates */}
            <div className="flex items-center justify-between border-t border-outline-variant pt-3 shrink-0">
              <div className="flex items-center space-x-6">
                <span className="font-label-sm text-label-sm text-secondary">DELTA_VARIANCE: 0.000</span>
                <span className="font-label-sm text-label-sm text-secondary">ALIGNMENT: ORTHOGONAL</span>
              </div>
              <div className="flex items-center space-x-2">
                <span className="w-1.5 h-1.5 bg-primary"></span>
                <span className="font-label-sm text-label-sm text-primary">LATTICE ACTIVE</span>
              </div>
            </div>
          </div>
        </section>
      </div>

      <Footer />
    </>
  )
}
