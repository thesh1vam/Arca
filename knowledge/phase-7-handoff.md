# Arca Architecture Visualization — Phase 7 Implementation & Phase 8 Handoff

This document defines the architecture-to-graph adapter, automated ELK layout engine, React Flow visualization components, selection state integration, limitations, and the handoff boundary from Phase 7 (Architecture Visualization) to Phase 8 (Component Explanations & Citations).

---

## 1. End-to-End Visualization Pipeline

```
Validated Architecture Domain Model (Phase 6 Result)
  │
  ▼
1. Architecture State Store (`useArchitectureState`)
   - `architecture`: Canonical `Architecture` model
   - `generationRequest`: Request lifecycle state (idle, pending, success, error)
  │
  ▼
2. Architecture-to-Graph Adapter (`mapArchitectureToGraph`)
   - Transforms canonical `Component` list to `@xyflow/react` `Node<ArchitectureNodeData>`
   - Maps domain `ComponentType` to visual presentation variants (`database`, `service`, `gateway`, etc.)
   - Validates connection endpoints: filters dangling references and self-connections
   - Maps `Connection` objects to `@xyflow/react` `Edge<ArchitectureEdgeData>` with protocol badges
   - Does NOT mutate source architecture data (immutable transformation)
   - Synchronizes initial node selection state with `selectedComponentId`
  │
  ▼
3. Automatic Hierarchical Layout (`computeGraphLayout` via ELK.js)
   - Uses `elkjs/lib/elk.bundled.js` with `layered` (Sugiyama) algorithm
   - Layout direction: `RIGHT` (horizontal left-to-right architecture data flow)
   - Node separation (60px) and layer separation (120px) for readable topologies
   - Handles cycles, disconnected subgraphs, empty graphs, and single nodes safely
   - Fallback grid layout (`computeFallbackGridLayout`) if layout execution fails
   - Non-blocking asynchronous layout execution with loading indicator
  │
  ▼
4. React Flow Canvas (`ArchitectureDiagram`)
   - Renders custom node type `architectureNode` via `ArchitectureNodeComponent`
   - Smooth curved bezier edges with protocol pill labels and arrow markers
   - Interactive zoom/pan, minimap, controls, and blueprint dot grid background
   - Node click handler forwards component ID to `useSelectionState.selectComponent`
   - Canvas background click triggers `useSelectionState.clearSelection`
  │
  ▼
5. Architecture Workspace (`ArchitectureWorkspace`)
   - Integrated into canonical Stitch 16:9 canvas (`currentScreen === 'workspace'`)
   - Full-bleed workspace layout with top navigation header and status badges
   - Selected component inspector drawer displaying tier, protocol, descriptions, and citations
   - Defensive states: Loading (skeleton with spinner), Error (retry prompt), Empty (guidance)
```

---

## 2. Component Directory Structure

| Module | File | Responsibility |
|---|---|---|
| `components/architecture/types.ts` | `types.ts` | Node data, edge data, presentation variants, and layout options. |
| `components/architecture/adapter.ts` | `adapter.ts` | Pure deterministic mapping from canonical `Architecture` to React Flow nodes/edges. |
| `components/architecture/layout.ts` | `layout.ts` | Asynchronous ELK.js layout engine with safe fallback grid placement. |
| `components/architecture/ArchitectureNodeComponent.tsx` | `ArchitectureNodeComponent.tsx` | Custom React Flow node styled to Google Stitch tokens with category badges and Left/Right handles. |
| `components/architecture/ArchitectureDiagram.tsx` | `ArchitectureDiagram.tsx` | Client React Flow canvas wrapper with zoom/pan controls, minimap, and selection events. |
| `components/architecture/ArchitectureWorkspace.tsx` | `ArchitectureWorkspace.tsx` | Workspace container screen integrating architecture state, selection hook, and inspector drawer. |
| `components/architecture/index.ts` | `index.ts` | Public export boundary for the architecture visualization subsystem. |

---

## 3. Dependencies & Compatibility

1. **`@xyflow/react` (`^12.4.4`)**:
   - Industry-standard, accessible graph visualization library for React 19.
   - Encapsulated strictly within client components (`"use client"`).
   - Bundles clean SVG-based nodes, edges, markers, and controls without server runtime dependencies.
2. **`elkjs` (`^0.9.3`)**:
   - Deterministic Eclipse Layout Kernel (ELK) layout engine.
   - Bundled variant (`elkjs/lib/elk.bundled.js`) avoids dynamic WebWorker or filesystem loading constraints on edge/client runtimes.
   - Fallback grid algorithm guarantees resilient graph rendering even if ELK encounters malformed graph structures.

---

## 4. State Integration & Selection Synchronization

- **Single Source of Truth**: The canonical `Architecture` model stored in `useArchitectureState` remains the immutable authority. Graph layout coordinates and selection states are purely view-level representations.
- **Selection Hook**: The workspace connects directly to `useSelectionState`:
  - `selectedComponentId`: Tracks the active component ID across the application.
  - Selecting a node in the diagram highlights the node with a Stitch-branded border (`ring-2 ring-primary`) and opens the inspector drawer.
  - Clicking the canvas background deselects the component.
- **Stale Selection Handling**: If the architecture model is regenerated or cleared, any stale `selectedComponentId` that no longer exists in `architecture.components` is safely ignored and gracefully cleared without throwing errors.

---

## 5. Stitch UI Design System Fidelity

- **Theme & Colors**:
  - Background: Deep slate blueprint grid (`#0B0F17` / `bg-canvas-base`) with subtle dot pattern.
  - Nodes: Glassmorphic dark slate cards (`bg-surface-elevated` / `border-surface-subtle`) with soft elevation shadows.
  - Category Badges: Presentation variants categorized into color-coded pill tags (e.g., amber for databases/storage, blue for compute/services, green for gateways, purple for brokers).
  - Handles: Styled connection handles on `Position.Left` (target) and `Position.Right` (source) aligning with left-to-right data flow.
- **Header & Navigation**:
  - Displays system title, component count badge, connection count badge, and "New Architecture" button returning to home.

---

## 6. Strict Boundaries & Phase 8 Handoff

1. **No Graph Mutation**:
   - The graph is strictly read-only. Dragging nodes does not mutate canonical coordinates in the domain store. Rewiring, deleting, or adding components via UI is strictly out of scope.
2. **Phase 8 Scope (Component Explanations & Citations)**:
   - The selected component inspector drawer in Phase 7 displays basic component metadata (ID, type, tier, description, technologies, and referenced citation IDs).
   - Phase 8 will introduce the deep "Explain Component" workflow, streaming AI rationale, and interactive citation popovers linked to the knowledge base.
3. **Phase 9 Scope (Architecture-Aware Q&A)**:
   - Conversational exploration and questioning over the full architecture model.
