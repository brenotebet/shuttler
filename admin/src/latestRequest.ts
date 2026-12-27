// Keeps only the newest of several overlapping requests.
//
// The panel refetches whenever a selection changes (report dates, the Users
// tab's org picker). Responses don't come back in the order they were sent: a
// 30-day report is slower than a 1-day one, and a big org's member list is
// slower than a small one. Without a check, whichever response lands last wins,
// so the screen can show data for a selection the admin has already left.

export type RequestTracker = {
  /** Call as a request starts. The returned function is true while it is still the newest request. */
  start(): () => boolean;
};

export function createRequestTracker(): RequestTracker {
  let latest = 0;
  return {
    start() {
      latest += 1;
      const id = latest;
      return () => id === latest;
    },
  };
}
