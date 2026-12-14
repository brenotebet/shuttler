// src/utils/directionsRefresh.ts
// When the rider map may call the directions API again for a waiting rider's
// route line and ETA (MapScreen fetchRoute).
//
// Bus positions land about every WRITE_MIN_INTERVAL_MS (4 s) per bus, and the
// rider map re-renders on every bus's update, so refetching on each update
// meant one billed Google Routes request every few seconds per waiting rider.
// Between fetches the route line is trimmed to the bus locally, so only the
// minutes text waits for the next fetch.

import { distanceMeters, type LatLng } from './busMotion';

/** At most one directions request per this interval for the same trip. */
export const DIRECTIONS_MIN_INTERVAL_MS = 10_000;

/** A bus that moved less than this since the last fetch keeps its ETA. */
export const DIRECTIONS_MIN_MOVE_M = 30;

export type DirectionsFetchMark = {
  /** Identifies the trip (e.g. request id + bus id); a new trip fetches at once. */
  key: string;
  atMs: number;
  /** Bus position the last fetch started from. */
  from: LatLng;
  /** Whether that fetch returned a route; a failed one is retried on the interval alone. */
  gotRoute: boolean;
};

export function shouldRefreshDirections(
  last: DirectionsFetchMark | null,
  key: string,
  from: LatLng,
  nowMs: number,
): boolean {
  if (!last || last.key !== key) return true;
  if (nowMs - last.atMs < DIRECTIONS_MIN_INTERVAL_MS) return false;
  if (!last.gotRoute) return true;
  return distanceMeters(last.from, from) >= DIRECTIONS_MIN_MOVE_M;
}
