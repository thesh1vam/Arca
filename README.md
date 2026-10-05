# Arca — “Systems, by design.”

Arca is a production-ready RAG-powered system design visualizer built to model, visualize, and reason about complex distributed software architectures with precision.

---

## Current Stack

- **Runtime & Edge Backend**: [Cloudflare Workers](https://developers.cloudflare.com/workers/) (`workerd` runtime)
- **Frontend Framework**: [React 19](https://react.dev/)
- **Build Tooling & Dev Server**: [Vite 8](https://vite.dev/)
- **Integration Plugin**: [`@cloudflare/vite-plugin`](https://developers.cloudflare.com/workers/vite-plugin/)
- **Deployment & CLI**: [Wrangler 4](https://developers.cloudflare.com/workers/wrangler/)
- **Language**: [TypeScript](https://www.typescriptlang.org/) (Strict mode)
- **Linter**: [Oxlint](https://oxc.rs/)

---

## Project Status

**Phase 1: Initial Foundation (Active)**

- Initialized production foundation with React, Vite, TypeScript, and Cloudflare Workers.
- Wrangler configured via `wrangler.jsonc` supporting Cloudflare Workers with Static Assets (`assets` configuration with SPA fallback).
- Edge Worker backend entry point at `src/worker/index.ts` handling API routing with selective Worker interception (`/api/*`).
- Live health endpoint implemented: `GET /api/health` returning `{ "status": "ok", "service": "arca" }`.
- Frontend maintained as a minimal technical scaffold placeholder awaiting UI design from Google Stitch.
- Strict type-checking, production bundling, and dry-run deployment validations passing.

---

## Getting Started

### Prerequisites

- Node.js `^20.0.0` or higher (tested on Node v25)
- npm `^10.0.0` or higher

### Installation

```bash
npm install
```

### Local Development

Start the local Vite development server powered by Cloudflare's `workerd` runtime:

```bash
npm run dev
```

The application will be accessible at:
- Frontend: `http://localhost:5173/`
- Health Endpoint: `http://localhost:5173/api/health`

### Type Checking & Linting

```bash
# Type check both frontend and worker configurations
npm run typecheck

# Lint codebase with Oxlint
npm run lint
```

### Production Build & Preview

Build the client assets and Worker bundle:

```bash
npm run build
```

Preview the production build locally inside the `workerd` runtime:

```bash
npm run preview
```

### Cloudflare Deployment

Deploy the project to Cloudflare Workers with static assets:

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
├── dist/                     # Production build artifacts
│   ├── arca/                 # Worker bundle & generated config
│   └── client/               # Vite static SPA assets
├── src/
│   ├── worker/
│   │   └── index.ts          # Cloudflare Worker entry point (/api/health)
│   ├── App.tsx               # Minimal technical placeholder
│   └── main.tsx              # React DOM mounting
├── public/                   # Static public assets
├── wrangler.jsonc            # Cloudflare Workers & static assets configuration
├── vite.config.ts            # Vite configuration with React & Cloudflare plugins
├── tsconfig.json             # Root TypeScript project references
├── tsconfig.app.json         # Client-side TypeScript configuration
├── tsconfig.node.json        # Tooling TypeScript configuration
└── worker-configuration.d.ts # Generated Cloudflare runtime & environment types
```
