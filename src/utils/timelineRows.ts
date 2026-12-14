// src/utils/timelineRows.ts
// Which rows the rider bus card's stop timeline (components/BusRouteTimeline)
// lists. Pure so it can be unit-tested.

/** Stops listed before the rest are folded into "+N more stops". */
export const TIMELINE_SHOWN_STOPS = 3;

export type TimelineRow = { kind: 'stop'; name: string; index: number } | { kind: 'gap'; count: number };

/**
 * The next TIMELINE_SHOWN_STOPS stops; when the rider's stop comes later, the ones in
 * between fold into one "+N more stops" row so their stop is still listed.
 */
export function buildTimelineRows(
  upcoming: string[],
  highlightStop: string | null | undefined,
  atStop: string | null = null,
): TimelineRow[] {
  const rows: TimelineRow[] = upcoming.slice(0, TIMELINE_SHOWN_STOPS).map((name, index) => ({ kind: 'stop', name, index }));
  // The bus is at the rider's stop: "At X" already says so.
  const mineAt = highlightStop && highlightStop !== atStop ? upcoming.indexOf(highlightStop) : -1;
  if (mineAt >= TIMELINE_SHOWN_STOPS) {
    const skipped = mineAt - TIMELINE_SHOWN_STOPS;
    if (skipped > 0) rows.push({ kind: 'gap', count: skipped });
    rows.push({ kind: 'stop', name: upcoming[mineAt], index: mineAt });
  }
  return rows;
}

/**
 * One-line stand-in for the timeline, shown while the rider has a ride in
 * progress (their ride card already tracks their own stop):
 * "At Chapel · next Science Building" or "Heading to North Hall".
 */
export function compactBusLine(atStop: string | null, upcoming: string[]): string | null {
  const next = upcoming[0] ?? null;
  if (atStop) return next ? `At ${atStop} · next ${next}` : `At ${atStop}`;
  return next ? `Heading to ${next}` : null;
}
