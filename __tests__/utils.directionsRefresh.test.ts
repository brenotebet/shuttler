// __tests__/utils.directionsRefresh.test.ts
import {
  shouldRefreshDirections,
  DIRECTIONS_MIN_INTERVAL_MS,
  type DirectionsFetchMark,
} from '../src/utils/directionsRefresh';

const BUS = { latitude: 38.6045, longitude: -89.8127 };
// ~45 m north: one 4 s update at campus speed.
const BUS_MOVED = { latitude: 38.6049, longitude: -89.8127 };
// ~10 m north: creeping or GPS jitter.
const BUS_JITTER = { latitude: 38.60459, longitude: -89.8127 };

const mark = (over: Partial<DirectionsFetchMark> = {}): DirectionsFetchMark => ({
  key: 'req1|busA',
  atMs: 0,
  from: BUS,
  gotRoute: true,
  ...over,
});

describe('shouldRefreshDirections', () => {
  it('fetches at once for the first fetch of a trip', () => {
    expect(shouldRefreshDirections(null, 'req1|busA', BUS, 0)).toBe(true);
  });

  it('fetches at once when the trip changes (new request or bus)', () => {
    expect(shouldRefreshDirections(mark(), 'req1|busB', BUS_MOVED, 1000)).toBe(true);
    expect(shouldRefreshDirections(mark(), 'req2|busA', BUS_MOVED, 1000)).toBe(true);
  });

  it('skips the bus updates that land inside the interval, however far the bus moved', () => {
    expect(shouldRefreshDirections(mark(), 'req1|busA', BUS_MOVED, 4000)).toBe(false);
    expect(shouldRefreshDirections(mark(), 'req1|busA', BUS_MOVED, DIRECTIONS_MIN_INTERVAL_MS - 1)).toBe(false);
  });

  it('refetches after the interval once the bus has moved', () => {
    expect(shouldRefreshDirections(mark(), 'req1|busA', BUS_MOVED, DIRECTIONS_MIN_INTERVAL_MS)).toBe(true);
  });

  it('keeps the ETA of a parked or creeping bus', () => {
    expect(shouldRefreshDirections(mark(), 'req1|busA', BUS, DIRECTIONS_MIN_INTERVAL_MS * 6)).toBe(false);
    expect(shouldRefreshDirections(mark(), 'req1|busA', BUS_JITTER, DIRECTIONS_MIN_INTERVAL_MS * 6)).toBe(false);
  });

  it('retries a failed fetch on the interval even if the bus is parked', () => {
    const failed = mark({ gotRoute: false });
    expect(shouldRefreshDirections(failed, 'req1|busA', BUS, 4000)).toBe(false);
    expect(shouldRefreshDirections(failed, 'req1|busA', BUS, DIRECTIONS_MIN_INTERVAL_MS)).toBe(true);
  });
});
