import { TopNavBar, Footer } from '@/components/shell'
import { PrimaryButton } from '@/components/shared'

export interface OnboardingScreen3Props {
  onContinue: () => void
  onBack: () => void
  onSkip: () => void
}

export function OnboardingScreen3({
  onContinue,
  onBack,
  onSkip,
}: OnboardingScreen3Props) {
  return (
    <>
      <TopNavBar step={3} totalSteps={3} onSkip={onSkip} />

      {/* Center Canvas: Architectural 12-Column Grid Split */}
      <div className="flex-1 grid grid-cols-12 relative overflow-hidden bg-surface min-h-0">
        {/* CAD Structural Calibration Nodes */}
        <div className="absolute top-0 left-[48px] w-2 h-2 text-outline-variant font-label-sm select-none pointer-events-none -translate-x-1/2 -translate-y-1/2 flex items-center justify-center">
          +
        </div>
        <div className="absolute top-0 right-[48px] w-2 h-2 text-outline-variant font-label-sm select-none pointer-events-none translate-x-1/2 -translate-y-1/2 flex items-center justify-center">
          +
        </div>
        <div className="absolute bottom-0 left-[48px] w-2 h-2 text-outline-variant font-label-sm select-none pointer-events-none -translate-x-1/2 translate-y-1/2 flex items-center justify-center">
          +
        </div>
        <div className="absolute bottom-0 right-[48px] w-2 h-2 text-outline-variant font-label-sm select-none pointer-events-none translate-x-1/2 translate-y-1/2 flex items-center justify-center">
          +
        </div>

        {/* LEFT COLUMN: Editorial Briefing & Intent (5 Cols) */}
        <section className="col-span-5 border-r border-outline-variant flex flex-col justify-between p-[clamp(1.5rem,4vh,3rem)] pr-[clamp(1.5rem,4vw,4rem)] relative z-10 bg-surface min-h-0">
          {/* Header Matrix Identity Tag */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 bg-primary-container inline-block"></span>
              <span className="font-label-sm text-label-sm text-secondary uppercase tracking-[0.08em]">
                CANONICAL // ONBOARDING.STAGE_03
              </span>
            </div>
            <span className="font-label-sm text-label-sm text-outline tracking-widest">
              [ ST-03 ]
            </span>
          </div>

          {/* Headline & Precise Supporting Brief */}
          <div className="flex flex-col gap-[clamp(1rem,2.5vh,1.5rem)] my-auto max-w-[460px]">
            <h1 className="font-headline-lg text-[clamp(1.75rem,2.4vw,2.25rem)] text-on-surface tracking-tight leading-[1.12]">
              Turn ideas into clear system architectures.
            </h1>
            <p className="font-body-lg text-[clamp(0.875rem,1.1vw,1.125rem)] text-secondary leading-[1.55]">
              Start with an idea, and Arca turns it into a clear, connected architecture.
            </p>

            {/* Micro Specification Nodes */}
            <div className="mt-2 md:mt-space-md pt-2 md:pt-space-md border-t border-outline-variant flex flex-col gap-2">
              <div className="flex items-center justify-between font-label-sm text-label-sm">
                <span className="text-secondary uppercase">INPUT TYPE</span>
                <span className="text-on-surface font-label-md">NATURAL THOUGHT // REQ_SPEC</span>
              </div>
              <div className="flex items-center justify-between font-label-sm text-label-sm">
                <span className="text-secondary uppercase">SYNTHESIS</span>
                <span className="text-primary font-label-md">DETERMINISTIC TOPOLOGY</span>
              </div>
              <div className="flex items-center justify-between font-label-sm text-label-sm">
                <span className="text-secondary uppercase">SCHEMATIC CADENCE</span>
                <span className="text-on-surface font-label-md">HIERARCHICAL MESH [0.4.1]</span>
              </div>
            </div>
          </div>

          {/* Primary Action Area */}
          <div className="pt-4 md:pt-space-lg flex items-center justify-between shrink-0">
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
            <span className="font-label-sm text-label-sm text-secondary tracking-widest uppercase">
              [ ENTER ↵ ]
            </span>
          </div>
        </section>

        {/* RIGHT COLUMN: Abstract CAD Graphic Art (7 Cols) */}
        <section
          className="col-span-7 relative bg-surface-container-lowest flex items-center justify-center p-0 overflow-hidden min-h-0"
          style={{
            background:
              'radial-gradient(circle at 35% 50%, rgba(216, 90, 56, 0.04) 0%, rgba(15, 14, 13, 0) 65%), rgb(15, 14, 13)',
          }}
        >
          {/* Blueprint Coordinate System Watermark */}
          <div className="absolute inset-0 pointer-events-none opacity-20">
            <div
              className="w-full h-full"
              style={{
                backgroundSize: '32px 32px',
                backgroundImage:
                  'linear-gradient(to right, #2E2B28 1px, transparent 1px), linear-gradient(to bottom, #2E2B28 1px, transparent 1px)',
              }}
            ></div>
          </div>

          {/* Section Corner Crosshairs */}
          <span className="absolute top-4 left-4 font-label-sm text-label-sm text-outline select-none">
            + 00.00
          </span>
          <span className="absolute top-4 right-4 font-label-sm text-label-sm text-outline select-none">
            TRANSMUTE.STAGE // 03
          </span>
          <span className="absolute bottom-4 left-4 font-label-sm text-label-sm text-outline select-none">
            ORIGIN_COORD [0,0]
          </span>
          <span className="absolute bottom-4 right-4 font-label-sm text-label-sm text-outline select-none">
            TOPOLOGY [CONNECTED]
          </span>

          {/* Structural Vector Architectural Graphic: IDEA -> ARCHITECTURE */}
          <div className="w-full h-full flex items-center justify-center relative p-4 md:p-6 lg:p-8 min-h-0">
            <svg
              className="w-full h-full max-w-[720px] max-h-[580px] object-contain overflow-visible"
              fill="none"
              viewBox="0 0 760 600"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <linearGradient
                  id="ideaToArch"
                  x1="120"
                  y1="300"
                  x2="680"
                  y2="300"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#D85A38" stopOpacity="0.95"></stop>
                  <stop offset="30%" stopColor="#b5492d" stopOpacity="0.7"></stop>
                  <stop offset="65%" stopColor="#8C857B" stopOpacity="0.6"></stop>
                  <stop offset="100%" stopColor="#D1C7BD" stopOpacity="0.9"></stop>
                </linearGradient>
                <linearGradient
                  id="mainStemGrad"
                  x1="126"
                  y1="300"
                  x2="260"
                  y2="300"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#D85A38"></stop>
                  <stop offset="100%" stopColor="#b5492d"></stop>
                </linearGradient>
                <radialGradient
                  id="originGlow"
                  cx="120"
                  cy="300"
                  r="140"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#D85A38" stopOpacity="0.22"></stop>
                  <stop offset="60%" stopColor="#D85A38" stopOpacity="0.04"></stop>
                  <stop offset="100%" stopColor="#141312" stopOpacity="0"></stop>
                </radialGradient>
              </defs>

              {/* Concentric Pulse Rings at Singularity */}
              <circle cx="120" cy="300" opacity="0.6" r="160" stroke="#2E2B28" strokeDasharray="3 4" strokeWidth="1"></circle>
              <circle cx="120" cy="300" opacity="0.8" r="110" stroke="#2E2B28" strokeDasharray="2 3" strokeWidth="1"></circle>
              <circle cx="120" cy="300" r="60" stroke="#58423C" strokeWidth="1"></circle>
              <circle cx="120" cy="300" r="28" stroke="#D85A38" strokeWidth="1.2"></circle>
              <circle cx="120" cy="300" fill="url(#originGlow)" r="140"></circle>

              {/* Core Origin Singularity Node */}
              <rect fill="#D85A38" height="12" width="12" x="114" y="294"></rect>
              <circle cx="120" cy="300" fill="#141312" r="2.5"></circle>

              {/* Origin Label */}
              <text fill="#D85A38" fontFamily="JetBrains Mono" fontSize="10" fontWeight="600" letterSpacing="0.1em" textAnchor="middle" x="120" y="335">
                RAW_CONCEPT [NODE.00]
              </text>
              <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="9" letterSpacing="0.08em" textAnchor="middle" x="120" y="265">
                FOCAL ORIGIN
              </text>

              {/* Primary Central Axis Conduit */}
              <line stroke="url(#mainStemGrad)" strokeWidth="1.5" x1="126" x2="260" y1="300" y2="300"></line>

              {/* Radiating Divergent Conduits */}
              <path d="M 120 294 L 120 160 L 280 160" fill="none" stroke="#58423C" strokeDasharray="2 2" strokeWidth="1"></path>
              <path d="M 120 306 L 120 440 L 280 440" fill="none" stroke="#58423C" strokeDasharray="2 2" strokeWidth="1"></path>

              {/* Diagonal Routes */}
              <path d="M 132 288 L 220 200 L 310 200" fill="none" stroke="url(#ideaToArch)" strokeWidth="1.2"></path>
              <path d="M 132 312 L 220 400 L 310 400" fill="none" stroke="url(#ideaToArch)" strokeWidth="1.2"></path>

              {/* Intermediate Transformation Stage */}
              <line stroke="#2E2B28" strokeDasharray="4 4" strokeWidth="1" x1="280" x2="280" y1="90" y2="510"></line>
              <text fill="#58423C" fontFamily="JetBrains Mono" fontSize="8" letterSpacing="0.12em" x="286" y="105">
                SYNTHESIS_VECTOR
              </text>

              {/* Intermediate Sub-Nodes */}
              <rect fill="#141312" height="8" stroke="#D85A38" strokeWidth="1" width="8" x="254" y="296"></rect>
              <rect fill="#141312" height="8" stroke="#8C857B" strokeWidth="1" width="8" x="306" y="196"></rect>
              <rect fill="#141312" height="8" stroke="#8C857B" strokeWidth="1" width="8" x="306" y="396"></rect>

              {/* Bus Expansion Lines */}
              <path d="M 314 200 L 410 200 L 440 140 L 510 140" fill="none" stroke="#8C857B" strokeWidth="1.2"></path>
              <path d="M 314 200 L 410 200 L 440 230 L 510 230" fill="none" stroke="#8C857B" strokeWidth="1"></path>

              <path d="M 262 300 L 380 300 L 420 300 L 510 300" fill="none" stroke="#D1C7BD" strokeWidth="1.5"></path>
              <path d="M 380 300 L 410 335 L 510 335" fill="none" stroke="#58423C" strokeDasharray="3 3" strokeWidth="1"></path>

              <path d="M 314 400 L 410 400 L 440 370 L 510 370" fill="none" stroke="#8C857B" strokeWidth="1"></path>
              <path d="M 314 400 L 410 400 L 440 460 L 510 460" fill="none" stroke="#8C857B" strokeWidth="1.2"></path>

              {/* Tectonic Cross-System Bus Interlinks */}
              <line stroke="#2E2B28" strokeWidth="1" x1="560" x2="560" y1="140" y2="460"></line>
              <line stroke="#2E2B28" strokeDasharray="2 4" strokeWidth="1" x1="650" x2="650" y1="140" y2="460"></line>

              {/* Module 01: Core Ingestion Service */}
              <g transform="translate(510, 115)">
                <rect fill="#1B1A18" height="50" stroke="#2E2B28" strokeWidth="1" width="170" x="0" y="0"></rect>
                <line stroke="#2E2B28" strokeWidth="1" x1="0" x2="170" y1="18" y2="18"></line>
                <text fill="#D1C7BD" fontFamily="JetBrains Mono" fontSize="8" fontWeight="600" letterSpacing="0.08em" x="10" y="13">
                  MOD.01 // INGESTION
                </text>
                <text fill="#58423C" fontFamily="JetBrains Mono" fontSize="7" x="156" y="13">01</text>
                <rect fill="#D85A38" height="6" width="6" x="10" y="28"></rect>
                <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8" x="22" y="34">PARSER_SUBSYSTEM</text>
                <text fill="#6DD4EE" fontFamily="JetBrains Mono" fontSize="8" x="146" y="34">ACK</text>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="-3" y="22"></rect>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="167" y="22"></rect>
              </g>

              {/* Module 02: Schema Registry & Graph Broker */}
              <g transform="translate(510, 205)">
                <rect fill="#1B1A18" height="50" stroke="#2E2B28" strokeWidth="1" width="190" x="0" y="0"></rect>
                <line stroke="#2E2B28" strokeWidth="1" x1="0" x2="190" y1="18" y2="18"></line>
                <text fill="#D1C7BD" fontFamily="JetBrains Mono" fontSize="8" fontWeight="600" letterSpacing="0.08em" x="10" y="13">
                  MOD.02 // TOPOLOGY BROKER
                </text>
                <text fill="#58423C" fontFamily="JetBrains Mono" fontSize="7" x="176" y="13">02</text>
                <circle cx="13" cy="31" fill="#6DD4EE" r="3"></circle>
                <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8" x="22" y="34">RELATION_MATRIX_V4</text>
                <text fill="#D85A38" fontFamily="JetBrains Mono" fontSize="8" x="152" y="34">SYNC</text>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="-3" y="22"></rect>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="187" y="22"></rect>
              </g>

              {/* Module 03: Central Consensus Engine */}
              <g transform="translate(510, 280)">
                <rect fill="#242220" height="56" stroke="#D1C7BD" strokeWidth="1" width="200" x="0" y="0"></rect>
                <line stroke="#3D3935" strokeWidth="1" x1="0" x2="200" y1="20" y2="20"></line>
                <rect fill="#D85A38" height="56" width="4" x="0" y="0"></rect>
                <text fill="#E6E1DF" fontFamily="JetBrains Mono" fontSize="9" fontWeight="600" letterSpacing="0.08em" x="12" y="14">
                  CORE.03 // STATE ENGINE
                </text>
                <text fill="#D85A38" fontFamily="JetBrains Mono" fontSize="8" x="184" y="14">[ACT]</text>
                <text fill="#CFC5BB" fontFamily="JetBrains Mono" fontSize="8.5" x="12" y="36">DETERMINISTIC_DISPATCH</text>
                <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="7.5" x="12" y="47">LATENCY: &lt; 0.14MS // INTEGRATED</text>
                <rect fill="#D85A38" height="6" width="6" x="-3" y="25"></rect>
                <rect fill="#D1C7BD" height="6" width="6" x="197" y="25"></rect>
              </g>

              {/* Module 04: Edge Projection & Delivery */}
              <g transform="translate(510, 355)">
                <rect fill="#1B1A18" height="46" stroke="#2E2B28" strokeWidth="1" width="180" x="0" y="0"></rect>
                <line stroke="#2E2B28" strokeWidth="1" x1="0" x2="180" y1="18" y2="18"></line>
                <text fill="#D1C7BD" fontFamily="JetBrains Mono" fontSize="8" fontWeight="600" letterSpacing="0.08em" x="10" y="13">
                  MOD.04 // EDGE FABRIC
                </text>
                <text fill="#58423C" fontFamily="JetBrains Mono" fontSize="7" x="166" y="13">04</text>
                <rect fill="#8C857B" height="5" width="5" x="10" y="27"></rect>
                <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8" x="22" y="32">GLOBAL_PROPAGATION</text>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="-3" y="20"></rect>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="177" y="20"></rect>
              </g>

              {/* Module 05: Telemetry & Memory Ledger */}
              <g transform="translate(510, 435)">
                <rect fill="#1B1A18" height="48" stroke="#2E2B28" strokeWidth="1" width="170" x="0" y="0"></rect>
                <line stroke="#2E2B28" strokeWidth="1" x1="0" x2="170" y1="18" y2="18"></line>
                <text fill="#D1C7BD" fontFamily="JetBrains Mono" fontSize="8" fontWeight="600" letterSpacing="0.08em" x="10" y="13">
                  MOD.05 // LEDGER
                </text>
                <text fill="#58423C" fontFamily="JetBrains Mono" fontSize="7" x="156" y="13">05</text>
                <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8" x="10" y="33">ZERO_LOSS_PERSISTENCE</text>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="-3" y="21"></rect>
                <rect fill="#141312" height="6" stroke="#8C857B" strokeWidth="1" width="6" x="167" y="21"></rect>
              </g>

              {/* Topological Cohesion Annotation */}
              <path d="M 690 140 L 720 140 L 720 460 L 690 460" fill="none" stroke="#58423C" strokeDasharray="3 3" strokeWidth="1"></path>
              <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8" letterSpacing="0.12em" transform="rotate(90, 730, 304)" x="730" y="304">
                TOPOLOGICAL COHESION
              </text>

              {/* Origin to Modular Spread Annotation */}
              <line stroke="#2E2B28" strokeWidth="1" x1="120" x2="680" y1="500" y2="500"></line>
              <line stroke="#2E2B28" strokeWidth="1" x1="120" x2="120" y1="495" y2="505"></line>
              <line stroke="#2E2B28" strokeWidth="1" x1="680" x2="680" y1="495" y2="505"></line>
              <text fill="#8C857B" fontFamily="JetBrains Mono" fontSize="8.5" letterSpacing="0.15em" textAnchor="middle" x="400" y="520">
                AUTOMATED EVOLUTION: RAW IDEA ➔ CONNECTED SYSTEM ARCHITECTURE
              </text>
            </svg>
          </div>
        </section>
      </div>

      <Footer />
    </>
  )
}
