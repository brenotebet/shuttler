// backend/rateLimiter.ts
//
// Fixed-window, in-memory rate limiter used by the routes in samlServer.ts.
// Each key (an IP, a uid, a driver:rider pair) gets `max` calls per
// `windowMs`.
//
// Keys whose window has ended are forgotten, at most once per window, so
// memory follows the keys seen in the last couple of windows rather than
// every key since the process started. That matters for the unauthenticated
// routes (GET /public/live/:slug, join codes, waitlist): each new IP used to
// add an entry for good, and one IPv6 /64 can send from as many addresses as
// it likes.

export type RateLimiter = {
  /** Counts a call for `key`; true when `key` is over its limit for this window. */
  (key: string): boolean;
  /** How many keys are being tracked (for tests and logs). */
  readonly size: number;
};

export function createRateLimiter(
  windowMs: number,
  max: number,
  now: () => number = Date.now,
): RateLimiter {
  const map = new Map<string, { count: number; windowStart: number }>();
  let lastPruneMs = now();

  const prune = (nowMs: number) => {
    for (const [key, entry] of map) {
      if (nowMs - entry.windowStart > windowMs) map.delete(key);
    }
    lastPruneMs = nowMs;
  };

  const check = (key: string): boolean => {
    const nowMs = now();
    if (nowMs - lastPruneMs > windowMs) prune(nowMs);

    const entry = map.get(key);
    if (!entry || nowMs - entry.windowStart > windowMs) {
      map.set(key, { count: 1, windowStart: nowMs });
      return false;
    }
    entry.count += 1;
    return entry.count > max;
  };

  Object.defineProperty(check, 'size', { get: () => map.size });
  return check as RateLimiter;
}
