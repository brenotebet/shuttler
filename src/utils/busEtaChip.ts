// src/utils/busEtaChip.ts
// Text for the timing chip on the rider's bus card.
//
// The minutes come from driving directions, which take the shortest road and
// know nothing about the route's stop order. So minutes are only shown when
// that's the trip the bus will actually make: straight to the rider (no
// request), or straight to their stop when it's the bus's next stop. Further
// along the loop we count stops instead of guessing a time.

export type BusEtaChipInput = {
  /** Driving time from the bus (e.g. "4 mins"): to the rider's stop when they have one, else to the rider. */
  etaText: string | null;
  /** Name of the stop the rider requested, when they have an active request. */
  riderStop: string | null;
  /** Stop the bus is at now, if any. */
  atStop: string | null;
  /** The bus's next stops in route order, or null when its route order is unknown. */
  upcoming: string[] | null;
};

export function busEtaChipText({ etaText, riderStop, atStop, upcoming }: BusEtaChipInput): string | null {
  if (!riderStop) return etaText ? `${etaText} to you` : null;
  if (atStop === riderStop) return 'At your stop';
  if (!upcoming) return etaText ? `${etaText} to your stop` : null;

  const idx = upcoming.indexOf(riderStop);
  if (idx < 0) return null; // this bus doesn't serve the rider's stop
  if (idx === 0) return etaText ? `${etaText} to your stop` : 'Your stop is next';
  return `${idx + 1} stops to your stop`;
}
