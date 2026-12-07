// src/utils/childSelection.ts
// Which child a parent's next stop request is for (MapScreen's "Tracking …"
// pill). The driver sees this name on the request card, so it must always be
// one of the parent's current child profiles.

/**
 * Re-pick the selected child after the parent's child list reloads (e.g.
 * back from My Children). Keeps the selection if that child still exists —
 * using the fresh profile, in case its grade changed — and otherwise falls
 * back to the only child, or to no selection when there are several.
 */
export function reconcileSelectedChild<T extends { id: string }>(
  selected: T | null,
  profiles: T[],
): T | null {
  if (selected) {
    const fresh = profiles.find((p) => p.id === selected.id);
    if (fresh) return fresh;
  }
  return profiles.length === 1 ? profiles[0] : null;
}
