/**
 * Selected Component State Boundary.
 *
 * Tracks the actively selected architecture component strictly by reference/identity
 * (e.g. unique ID), completely decoupled from the architecture model itself.
 *
 * By storing only an identifier:
 * 1. The architecture remains the single source of truth for component data.
 * 2. Selection does not duplicate data or create stale object references.
 * 3. Inspecting or deselecting components does not mutate or clone architecture data.
 */

export interface SelectedComponentState {
  readonly selectedComponentId: string | null
}

export const initialSelectedComponentState: SelectedComponentState = {
  selectedComponentId: null,
}
