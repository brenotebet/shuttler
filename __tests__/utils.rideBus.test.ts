// __tests__/utils.rideBus.test.ts
import { pickRideBusId } from '../src/utils/rideBus';

// Roughly 111 m per 0.001° of latitude.
const STOP = { latitude: 38.6, longitude: -89.8 };
const at = (metersNorth: number) => ({ latitude: STOP.latitude + metersNorth / 111_000, longitude: STOP.longitude });

function pick(opts: {
  buses: Record<string, { m: number; route?: string | null; fresh?: boolean }>;
  requestRouteId?: string | null;
}) {
  const ids = Object.keys(opts.buses);
  return pickRideBusId({
    busIds: ids,
    freshBusIds: ids.filter((id) => opts.buses[id].fresh !== false),
    locate: (id) => (opts.buses[id] ? at(opts.buses[id].m) : undefined),
    busRouteIds: Object.fromEntries(ids.map((id) => [id, opts.buses[id].route ?? null])),
    requestRouteId: opts.requestRouteId ?? null,
    stop: STOP,
  });
}

describe('pickRideBusId', () => {
  it('picks the closest bus when every bus is updating (unchanged behavior)', () => {
    expect(pick({ buses: { a: { m: 800 }, b: { m: 200 }, c: { m: 500 } } })).toBe('b');
  });

  it('prefers a bus on the request route, then falls back to any bus (unchanged behavior)', () => {
    expect(pick({ buses: { near: { m: 50, route: 'r2' }, onRoute: { m: 900, route: 'r1' } }, requestRouteId: 'r1' })).toBe('onRoute');
    expect(pick({ buses: { a: { m: 300, route: 'r2' }, b: { m: 100, route: 'r3' } }, requestRouteId: 'r1' })).toBe('b');
  });

  it('skips a stale bus frozen near the stop for one that is still moving', () => {
    expect(pick({ buses: { frozen: { m: 20, fresh: false }, live: { m: 1200 } } })).toBe('live');
    expect(pick({
      buses: { frozen: { m: 20, route: 'r1', fresh: false }, live: { m: 1200, route: 'r1' } },
      requestRouteId: 'r1',
    })).toBe('live');
  });

  it('still prefers the request route over freshness', () => {
    // An off-route bus never serves the request, so a stale bus on the route wins.
    expect(pick({
      buses: { staleOnRoute: { m: 600, route: 'r1', fresh: false }, liveOffRoute: { m: 100, route: 'r2' } },
      requestRouteId: 'r1',
    })).toBe('staleOnRoute');
  });

  it('falls back to the closest stale bus when no bus is updating', () => {
    expect(pick({ buses: { a: { m: 700, fresh: false }, b: { m: 300, fresh: false } } })).toBe('b');
  });

  it('returns null with no locatable bus', () => {
    expect(pick({ buses: {} })).toBeNull();
    expect(pickRideBusId({
      busIds: ['ghost'], freshBusIds: ['ghost'], locate: () => undefined,
      busRouteIds: {}, requestRouteId: null, stop: STOP,
    })).toBeNull();
  });
});
