# Arca — “Systems, by design.”

Arca is a production-first RAG system-design visualizer built to model, visualize, and reason about complex distributed software architectures with precision.

---

## Current Stack

- **Application Framework**: [Next.js 15 (App Router)](https://nextjs.org/)
- **Frontend Framework**: [React 19](https://react.dev/)
- **Runtime & Edge Deployment**: [Cloudflare Workers](https://developers.cloudflare.com/workers/) via [@opennextjs/cloudflare](https://opennext.js.org/cloudflare)
- **Deployment CLI**: [Wrangler 4](https://developers.cloudflare.com/workers/wrangler/)
- **Styling**: [Tailwind CSS 3](https://tailwindcss.com/) / PostCSS
- **Language**: [TypeScript](https://www.typescriptlang.org/) (Strict mode)
- **Linter**: [Oxlint](https://oxc.rs/)

---

## Project Status

**Phase 1: Next.js Foundation & Canonical 16:9 Stitch UI**

- Migrated to Next.js App Router (`app/layout.tsx`, `app/page.tsx`, `app/api/health/route.ts`).
- Server Components by default; `"use client"` applied strictly where interactive state machines/listeners are required (`ArcaApp`, `ArcaHome`, `AppShell`).
- Canonical 1440×810 Stitch design canvas implemented with dynamic `16:9` uniform scaling using React `useSyncExternalStore`, adapting smoothly to any viewport without distortion, cropping, or scrollbars.
- Implemented Google Stitch onboarding flow (Screens 1, 2, 3) and Arca Home screen with full visual fidelity, typography, architectural SVGs, and keyboard navigation.
- Cloudflare deployment configured via OpenNext Cloudflare adapter and `wrangler.jsonc`.
- Live health endpoint implemented: `GET /api/health` returning `{ "status": "ok", "service": "arca" }`.
- Strict type-checking, linting, Next.js production build, OpenNext worker bundling, and Wrangler dry-run validations passing.

**Phases 2–5: Domain, Contracts, Knowledge Base, Ingestion, & Semantic Retrieval**

- Established canonical domain models for requirements, architectures, citations, and Q&A.
- Implemented Zod schemas and API contracts for runtime safety and error mapping.
- Curated authoritative knowledge catalogue and offline ingestion pipeline for Cloudflare D1/Vectorize.
- Built production semantic retrieval layer with cosine vector search, D1 hydration, and authentic citations.

**Phase 6: Architecture Generation**

- Implemented end-to-end architecture generation pipeline (`POST /api/architecture/generate`).
- Grounded prompt synthesis using Phase 5 retrieved evidence and anti-hallucination constraints.
- Cloudflare Workers AI integration (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`) with native edge binding and REST fallback.
- Defensive JSON parsing, Zod schema validation, cross-field integrity checks (unique component IDs, valid connection endpoints, no self-loops, orphaned flow/risk checks).
- Authoritative citation grounding: resolves citation metadata from authentic retrieval results and rejects invented citations.

**Phase 7: Architecture Visualization**

- Implemented pure, immutable architecture-to-graph adapter (`mapArchitectureToGraph`) mapping canonical domain models to React Flow nodes/edges.
- Automated hierarchical Sugiyama graph layout powered by bundled ELK.js (`computeGraphLayout`) with deterministic fallback grid placement.
- Client-side React Flow interactive canvas (`ArchitectureDiagram`) featuring zoom, pan, minimap, controls, bezier curves with protocol labels, and blueprint grid background.
- Custom node components (`ArchitectureNodeComponent`) adhering to Stitch visual design tokens, category-coded badges, and connection handles.
- Integrated `ArchitectureWorkspace` with Phase 2.2 state hooks (`useArchitectureState`, `useSelectionState`, `useUiState`), handling empty, loading, error, and rendered states with an interactive component inspector drawer.

**Phase 8: Explanations + Citations**

- Zero-LLM architecture context reuse fast-path (`canReuseArchitectureContext`, `buildExplanationFromArchitectureContext`) avoiding redundant inference calls when existing validated architecture context is complete.
- Retrieval-backed component explanation pipeline (`POST /api/component/explain`, `ComponentExplainer`, `buildRetrievalQueryForComponent`).
- Grounded prompt construction synthesizing component purpose, selection rationale, alternatives considered, operational trade-offs, and evidence scarcity disclosures.
- Authoritative citation resolution: strictly verifies and resolves citations against D1-backed retrieval results and canonical architecture citations, dropping hallucinated citations without fabricating fallbacks.
- Stitch-aligned interactive `ComponentInspector` drawer in `ArchitectureWorkspace` with authentic citation links, focus pill selector, query input, deep analysis trigger, related component navigation chips, and resilient loading/error/retry states.

---

## Getting Started

### Prerequisites

- Node.js `^20.0.0` or higher (tested on Node v25)
- npm `^10.0.0` or higher

### Installation

```bash
npm install
```

### Runtime Execution Modes & Environment Configuration

Arca supports two operational execution environments:

1. **Cloudflare Worker Runtime (`npm run preview` or Deployed Worker)**:
   - Uses native Cloudflare bindings defined in `wrangler.jsonc`:
     - `AI`: Cloudflare Workers AI binding for embeddings (`@cf/baai/bge-base-en-v1.5`) and LLM generation (`@cf/meta/llama-3.3-70b-instruct-fp8-fast`).
     - `VECTORIZE`: Cloudflare Vectorize index binding (`arca-knowledge-base`, configured with `remote: true` so local preview proxies to remote Vectorize).
     - `DB`: Cloudflare D1 database binding (`arca-knowledge-db`).
   - In production or `npm run preview`, `@opennextjs/cloudflare` automatically provides these bindings through `getCloudflareContext().env`.

2. **Local Node.js Development (`npm run dev`)**:
   - `next dev` runs on a Node.js process.
   - To interact with Cloudflare services during local Node development without full `workerd` emulation, set your Cloudflare credentials in `.env.local` (server-side only, never prefixed with `NEXT_PUBLIC_`):
     ```env
     CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
     CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
     CLOUDFLARE_VECTORIZE_INDEX_NAME="arca-knowledge-base" # optional, defaults to arca-knowledge-base
     CLOUDFLARE_D1_DATABASE_ID="your-d1-database-id"        # optional, defaults to wrangler.jsonc DB id
     BETTER_AUTH_SECRET="replace-with-32+-char-random-secret"
     BETTER_AUTH_URL="http://localhost:3000"
     GOOGLE_CLIENT_ID="your-google-oauth-client-id"
     GOOGLE_CLIENT_SECRET="your-google-oauth-client-secret"
     CRON_SECRET="replace-with-64-char-hex-secret"
     ```
   - If bindings and credentials are both absent, endpoints fail fast with a controlled `503 SERVICE_UNAVAILABLE` diagnostic explaining exactly which binding or environment variable is missing.

### Local Development

Start the local Next.js development server on port 3000:

```bash
npm run dev
```

The application will be accessible at:
- Frontend: `http://localhost:3000/`
- Health Endpoint: `http://localhost:3000/api/health`

### Type Checking & Linting

```bash
# Type check application and API routes
npm run typecheck

# Lint codebase with Oxlint
npm run lint
```

### Production Build

Build the Next.js application:

```bash
npm run build
```

Build the OpenNext Cloudflare Worker bundle:

```bash
npm run build:worker
```

### Production-like Local Testing

Preview the built application locally inside Cloudflare Workers (`workerd`) via OpenNext / Wrangler:

```bash
npm run preview
```

### Cloudflare Knowledge Base & Vectorize Provisioning
Before running live ingestion or production semantic retrieval, provision Cloudflare D1 and Vectorize with metadata indexing:

```bash
# 1. Create Cloudflare D1 database and apply initial schema
npx wrangler d1 create arca-knowledge-db
npx wrangler d1 execute arca-knowledge-db --remote --file=./migrations/0001_initial_knowledge_base.sql

# 2. Create Vectorize index (768 dimensions for BAAI/bge-base-en-v1.5, cosine distance)
npx wrangler vectorize create arca-knowledge-base --dimensions=768 --metric=cosine

# 3. Create required metadata indexes for retrieval filtering
npx wrangler vectorize create-metadata-index arca-knowledge-base --property-name=sourceId --type=string
npx wrangler vectorize create-metadata-index arca-knowledge-base --property-name=documentId --type=string
```

### Cloudflare Deployment

Deploy the project to Cloudflare Workers via OpenNext:

```bash
npm run deploy
```

> **Note**: For local deployment validation without uploading, run:
> ```bash
> npx wrangler deploy --dry-run
> ```

---

## Architecture Overview

```
Arca
├── app/
│   ├── api/
│   │   ├── architecture/
│   │   │   └── generate/
│   │   │       └── route.ts  # Architecture generation endpoint (/api/architecture/generate)
│   │   ├── component/
│   │   │   └── explain/
│   │   │       └── route.ts  # Component explanation endpoint (/api/component/explain)
│   │   └── health/
│   │       └── route.ts      # Cloudflare Worker / Next.js edge route handler (/api/health)
│   ├── globals.css           # Tailwind base styles and Stitch design tokens
│   ├── layout.tsx            # Root Server Component layout (metadata, fonts)
│   └── page.tsx              # Root Server Component page (renders ArcaApp)
├── components/
│   ├── shell/                # Global layout shell and structural framing
│   │   ├── AppShell.tsx      # Full-viewport layout container (100vw × 100dvh)
│   │   ├── TopNavBar.tsx     # Brand navigation header with step counter & skip action
│   │   ├── Footer.tsx        # System status bar and coordinate footer
│   │   └── index.ts          # Public shell export boundary
│   ├── shared/               # Shared cross-feature UI primitives
│   │   ├── PrimaryButton.tsx # Editorial action button with arrow icon
│   │   └── index.ts          # Public shared primitives export boundary
│   ├── onboarding/           # Onboarding feature workflow
│   │   ├── OnboardingScreen1.tsx # Stage 01: Diagnosis & Entropy visual
│   │   ├── OnboardingScreen2.tsx # Stage 02: Architecture & Lattice visual
│   │   ├── OnboardingScreen3.tsx # Stage 03: Synthesis & Topology visual
│   │   └── index.ts          # Public onboarding export boundary
│   ├── home/                 # System description & workspace entry feature
│   │   ├── ArcaHome.tsx      # System prompt input canvas & curated architecture chips
│   │   └── index.ts          # Public home export boundary
│   ├── architecture/         # Phase 7 & 8 Architecture Visualization & Inspector
│   │   ├── types.ts          # Node, edge, presentation variants, and layout option types
│   │   ├── adapter.ts        # Pure architecture-to-graph adapter (mapArchitectureToGraph)
│   │   ├── layout.ts         # Automated hierarchical Sugiyama layout engine (ELK.js)
│   │   ├── ArchitectureNodeComponent.tsx # Stitch-styled custom React Flow node
│   │   ├── ArchitectureDiagram.tsx # Client-side interactive React Flow graph canvas
│   │   ├── ArchitectureWorkspace.tsx # Workspace screen container with inspector drawer
│   │   ├── ComponentInspector.tsx # Phase 8 interactive component explanation drawer
│   │   └── index.ts          # Public architecture visualization export boundary
├── state/                    # Phase 2.2 Application State Architecture
│   ├── request.ts            # Reusable async lifecycle boundary (idle, pending, success, error)
│   ├── ui.ts                 # UI presentation & navigation state (onboarding progression, screen, views)
│   ├── requirements.ts       # Structured requirements state boundary (presence & request lifecycle)
│   ├── architecture.ts       # Architecture model state boundary (presence, model & lifecycle)
│   ├── selection.ts          # Selected component state boundary (reference/identity only)
│   ├── qa.ts                 # Architecture-aware Q&A state boundary (input, messages, request lifecycle)
│   ├── provider.tsx          # Scoped React 19 Contexts, custom hooks & composed ArcaStateProvider
│   └── index.ts              # Public state module export boundary
├── domain/                   # Phase 2.3 Canonical Domain Model
│   ├── requirements.ts       # Canonical system requirements, constraints, assumptions
│   ├── citation.ts           # Grounding citations, chunks, and source metadata
│   ├── architecture.ts       # Architecture models, components, connections, flows, risks
│   ├── qa.ts                 # Architecture-aware Q&A message structures
│   └── index.ts              # Public domain export boundary
├── contracts/                # Phase 2.4 API Contract Boundaries
│   ├── error.ts              # Canonical API error contracts & error codes
│   ├── architecture.ts       # Architecture generation request & response contracts
│   ├── explain.ts            # Component explanation request & response contracts
│   ├── qa.ts                 # Architecture-aware Q&A request & response contracts
│   └── index.ts              # Public contracts export boundary
├── validation/               # Phase 2.5 Runtime Validation Boundaries
│   ├── requirements.ts       # Requirements Zod schemas & priority/category validation
│   ├── citation.ts           # Citation & knowledge chunk reference validation
│   ├── architecture.ts       # Architecture model, component, connection, flow, risk schemas
│   ├── qa.ts                 # Q&A message and role validation schemas
│   ├── contracts.ts          # API request payload validation schemas
│   ├── error.ts              # ZodError to canonical ApiErrorResponse mapping
│   └── index.ts              # Public validation export boundary
├── knowledge/                # Phase 3 Knowledge Base Foundation
│   ├── types.ts              # Knowledge domains, sources, provenance, and chunk metadata types
│   ├── taxonomy.ts           # System-design topic and architectural domain taxonomy
│   ├── catalogue.ts          # Curated source catalogue of authoritative literature & guides
│   ├── quality-policy.md     # Source selection criteria, licensing tiers & usage policy
│   ├── phase-4-handoff.md    # Ingestion pipeline specifications & Cloudflare free quota budget
│   ├── phase-8-handoff.md    # Phase 8 implementation notes & Phase 9 Q&A boundary constraints
│   └── index.ts              # Public knowledge base export boundary
├── ingestion/                # Phase 4 RAG Ingestion Pipeline
│   ├── config.ts             # Cloudflare Workers AI model parameters & quota constraints
│   ├── types.ts              # Document, section, chunk, and summary types
│   ├── eligibility.ts        # Source Quality Policy eligibility & safety gate
│   ├── parser.ts             # Markdown/HTML parser with heading hierarchy preservation
│   ├── chunker.ts            # Structure-aware chunker with context overlap & deterministic IDs
│   ├── embeddings.ts         # Workers AI client with batching, backoff, and offline mock
│   ├── storage.ts            # D1 and Vectorize storage adapters with deduplication
│   ├── seeds.ts              # Curated architectural seed literature for offline ingestion
│   ├── pipeline.ts           # End-to-end ingestion orchestrator
│   ├── cli.ts                # Administrative CLI entry point (npm run ingest)
│   └── index.ts              # Public ingestion export boundary
├── retrieval/                # Phase 5 Semantic Retrieval Layer
│   ├── types.ts              # Retrieval queries, options, matches, hydrated chunks, and error types
│   ├── vector-search.ts      # Cloudflare Vectorize search client & mock search provider
│   ├── hydration.ts          # D1 relational chunk hydrator with rank preservation
│   ├── context.ts            # Context deduplication, filtering, source diversity & token budget
│   ├── retriever.ts          # End-to-end SemanticRetriever orchestrator
│   └── index.ts              # Public retrieval export boundary
├── generation/               # Phase 6 & 8 Generation & Explanation Pipelines
│   ├── types.ts              # Generation prompt, provider, and error hierarchy types
│   ├── prompt.ts             # Deterministic prompt builder with grounding & anti-hallucination
│   ├── explain-prompt.ts     # Phase 8 component explanation prompt & retrieval query builders
│   ├── parser.ts             # Defensive JSON parser with markdown fence stripping
│   ├── integrity.ts          # Cross-field topology checks & authentic citation grounding
│   ├── provider.ts           # Cloudflare Workers AI client & mock generation provider
│   ├── generator.ts          # End-to-end ArchitectureGenerator orchestrator
│   ├── explainer.ts          # Phase 8 ComponentExplainer orchestrator with context reuse
│   └── index.ts              # Public generation export boundary
├── migrations/               # Cloudflare D1 SQL Migrations
│   └── 0001_initial_knowledge_base.sql # D1 schema for documents and chunks
├── public/
│   └── favicon.svg           # Static favicon asset
├── open-next.config.ts       # OpenNext Cloudflare adapter configuration
├── next.config.mjs           # Next.js configuration with OpenNext Cloudflare dev init
├── wrangler.jsonc            # Cloudflare Workers & OpenNext static assets configuration
├── tsconfig.json             # Root Next.js TypeScript configuration
├── global.d.ts               # Ambient asset and CSS declarations
└── worker-configuration.d.ts # Cloudflare runtime & environment type definitions
```

