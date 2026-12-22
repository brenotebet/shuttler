// __tests__/backend.rateLimiter.test.ts
// The in-memory limiter behind the backend's rate-limited routes
// (backend/rateLimiter.ts).

import { createRateLimiter } from '../backend/rateLimiter';

function clock(startMs = 1_800_000_000_000) {
  let t = startMs;
  return {
    now: () => t,
    advance: (ms: number) => { t += ms; },
  };
}

describe('createRateLimiter', () => {
  it('allows max calls per window, then refuses', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 3, c.now);
    expect([limit('a'), limit('a'), limit('a')]).toEqual([false, false, false]);
    expect(limit('a')).toBe(true);
    expect(limit('a')).toBe(true);
  });

  it('counts each key on its own', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 1, c.now);
    expect(limit('a')).toBe(false);
    expect(limit('b')).toBe(false);
    expect(limit('a')).toBe(true);
  });

  it('starts a new window once the old one has passed', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 1, c.now);
    limit('a');
    expect(limit('a')).toBe(true);
    c.advance(60_000);
    expect(limit('a')).toBe(true); // window is inclusive of its last ms
    c.advance(1);
    expect(limit('a')).toBe(false);
  });

  it('forgets keys whose window has ended instead of keeping every key forever', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 600, c.now);
    for (let i = 0; i < 1000; i++) limit(`2001:db8::${i.toString(16)}`);
    expect(limit.size).toBe(1000);

    c.advance(60_001);
    limit('next-visitor');
    expect(limit.size).toBe(1);
  });

  it('keeps keys that are still inside their window when it prunes', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 2, c.now);
    limit('old');
    c.advance(30_000);
    limit('recent');
    limit('recent');
    c.advance(30_001); // 'old' has expired, 'recent' has not
    expect(limit('recent')).toBe(true); // still counted, not reset by the prune
    expect(limit.size).toBe(1);
  });

  it('scans for expired keys at most once per window, not on every call', () => {
    const c = clock();
    const limit = createRateLimiter(60_000, 5, c.now);
    limit('a');
    c.advance(30_000);
    limit('x');
    c.advance(30_001);
    limit('b'); // prunes 'a'; 'x' is still in its window
    expect(limit.size).toBe(2);
    c.advance(30_000); // 'x' has now expired, but the next prune isn't due yet
    limit('c');
    expect(limit.size).toBe(3);
  });
});
