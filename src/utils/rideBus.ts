// src/utils/rideBus.ts
// Which bus the rider map treats as "your bus" for a request that no driver
// has been assigned to yet (it draws the ride line and the ETA from it).

import { distanceMeters, type LatLng } from './busMotion';

/**
 * The closest bus to the requested stop, preferring in this order:
 *   1. a bus on the request's route that is still updating,
 *   2. a bus on the request's route whose updates went stale,
 *   3. any bus that is still updating,
 *   4. any stale bus.
 * A stale bus (its driver backgrounded or closed the app) sits frozen
 * wherever it stopped writing, often right next to a stop. Picking it over
 * a bus that is moving gave the rider an ETA for a bus that wasn't coming.
 * Stale buses are still considered when nothing better exists, as before.
 */
export function pickRideBusId(params: {
  /** Every online bus, stale ones included. */
  busIds: readonly string[];
  /** The subset updated within the freshness window. */
  freshBusIds: readonly string[];
  locate: (id: string) => LatLng | undefined;
  busRouteIds: Record<string, string | null>;
  requestRouteId: string | null;
  stop: LatLng;
}): string | null {
  const { busIds, freshBusIds, locate, busRouteIds, requestRouteId, stop } = params;
  const fresh = new Set(freshBusIds);

  let bestId: string | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const id of busIds) {
    const loc = locate(id);
    if (!loc) continue;
    const onRoute = !!requestRouteId && busRouteIds[id] === requestRouteId;
    const rank = (onRoute ? 0 : 2) + (fresh.has(id) ? 0 : 1);
    const dist = distanceMeters(loc, stop);
    if (rank < bestRank || (rank === bestRank && dist < bestDist)) {
      bestId = id;
      bestRank = rank;
      bestDist = dist;
    }
  }

  return bestId;
}
