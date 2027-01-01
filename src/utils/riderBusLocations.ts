// src/utils/riderBusLocations.ts
// Keeps the rider map's bus-location state stable between snapshots.
//
// Every write to any bus doc fires the org-wide buses snapshot on the rider
// map, so MapScreen reuses the previous state object when nothing a rider can
// see changed, instead of re-rendering every bus marker each time.
//
// "Nothing changed" must include the bus's last-update time. A parked bus
// stops producing GPS fixes, so the driver app re-sends the same position
// every HEARTBEAT_INTERVAL_MS (see LocationContext) just to keep it fresh.
// Comparing only position, freshness, break and occupancy threw those
// heartbeats away: lastUpdated stayed at the time the bus stopped, so it
// showed "Updated 30s ago" and counting, then dropped off the map (and out of
// the request gate) FRESHNESS_WINDOW_SECONDS after it parked, while its driver
// was still sharing.

export type RiderBusLocationFields = {
  latitude: number;
  longitude: number;
  lastUpdated: Date;
  isFresh: boolean;
  onBreak: boolean;
  occupancy: 'open' | 'filling' | 'full' | null;
  breakEndsAtMs: number | null;
};

/** Whether a rider would see any difference between these two snapshots of one bus. */
export function sameRiderBusLocation(a: RiderBusLocationFields, b: RiderBusLocationFields): boolean {
  return (
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.lastUpdated.getTime() === b.lastUpdated.getTime() &&
    a.isFresh === b.isFresh &&
    a.onBreak === b.onBreak &&
    a.occupancy === b.occupancy &&
    a.breakEndsAtMs === b.breakEndsAtMs
  );
}

/**
 * `prev` if it holds the same buses as `next` and none of them changed (see
 * sameRiderBusLocation), otherwise `next`. For a state setter: returning the
 * same reference skips the re-render.
 */
export function keepBusLocationsIfUnchanged<T extends RiderBusLocationFields>(
  prev: Record<string, T>,
  next: Record<string, T>,
): Record<string, T> {
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return next;
  for (const id of nextKeys) {
    const p = prev[id];
    if (!p || !sameRiderBusLocation(p, next[id])) return next;
  }
  return prev;
}
