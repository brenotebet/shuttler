// src/utils/busPosition.ts
// Describes where another bus is along its route for the driver screen's
// fleet list. The nearest stop alone is misleading: a bus halfway between
// two stops would show as "at" whichever is a few metres closer. So a bus is
// only "at" a stop inside the arrival radius; once it pulls away it "left"
// the last stop it was actually at, heading to the one after it. With no
// stop visited yet (the driver just opened the app) we only say "near".

export type PositionStop = { id: string; name: string; latitude: number; longitude: number };

export type BusPosition =
  | { kind: 'at'; stop: PositionStop; next: PositionStop | null }
  | { kind: 'left'; stop: PositionStop; next: PositionStop | null }
  | { kind: 'near'; stop: PositionStop };

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** The stop after `stopId` on a looping route, or null on a one-stop route. */
function stopAfter(stopId: string, routeStops: PositionStop[]): PositionStop | null {
  const idx = routeStops.findIndex((s) => s.id === stopId);
  if (idx < 0 || routeStops.length < 2) return null;
  return routeStops[(idx + 1) % routeStops.length];
}

/**
 * @param routeStops       the bus's route stops, in driving order
 * @param lastVisitedStopId the last stop this bus was seen inside `atStopRadiusM` of, if any
 * @returns null when the route has no stops
 */
export function describeBusPosition(
  latitude: number,
  longitude: number,
  routeStops: PositionStop[],
  lastVisitedStopId: string | null,
  atStopRadiusM: number,
): BusPosition | null {
  if (routeStops.length === 0) return null;

  let nearest = routeStops[0];
  let nearestDist = Infinity;
  for (const stop of routeStops) {
    const d = distanceMeters(latitude, longitude, stop.latitude, stop.longitude);
    if (d < nearestDist) {
      nearestDist = d;
      nearest = stop;
    }
  }

  if (nearestDist <= atStopRadiusM) {
    return { kind: 'at', stop: nearest, next: stopAfter(nearest.id, routeStops) };
  }

  const lastVisited = lastVisitedStopId ? routeStops.find((s) => s.id === lastVisitedStopId) : undefined;
  if (lastVisited) {
    return { kind: 'left', stop: lastVisited, next: stopAfter(lastVisited.id, routeStops) };
  }

  return { kind: 'near', stop: nearest };
}

/** Short label for the fleet list, e.g. "At Carnegie", "Left Carnegie". */
export function busPositionLabel(position: BusPosition | null): string {
  if (!position) return 'En route';
  if (position.kind === 'at') return `At ${position.stop.name}`;
  if (position.kind === 'left') return `Left ${position.stop.name}`;
  return `Near ${position.stop.name}`;
}
