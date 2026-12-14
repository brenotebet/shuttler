// __tests__/utils.busPosition.test.ts
import { describeBusPosition, busPositionLabel, PositionStop } from '../src/utils/busPosition';

// Three stops ~1.1 km apart along a line of latitude (0.01° ≈ 1.1 km).
const A: PositionStop = { id: 'a', name: 'Carnegie', latitude: 38.6, longitude: -89.8 };
const B: PositionStop = { id: 'b', name: 'PAC', latitude: 38.61, longitude: -89.8 };
const C: PositionStop = { id: 'c', name: 'McKendree West', latitude: 38.62, longitude: -89.8 };
const route = [A, B, C];
const RADIUS = 55; // ~180 ft, the driver exit radius

describe('describeBusPosition', () => {
  it('returns null for a route with no stops', () => {
    expect(describeBusPosition(38.6, -89.8, [], null, RADIUS)).toBeNull();
  });

  it('is "at" a stop only inside the radius, with the next stop after it', () => {
    const pos = describeBusPosition(38.60005, -89.8, route, null, RADIUS);
    expect(pos).toEqual({ kind: 'at', stop: A, next: B });
  });

  it('wraps to the first stop after the last one', () => {
    const pos = describeBusPosition(C.latitude, C.longitude, route, null, RADIUS);
    expect(pos).toEqual({ kind: 'at', stop: C, next: A });
  });

  it('between stops, reports the last stop visited, not the nearest one', () => {
    // Left PAC heading to West, but currently a bit closer to PAC... and then closer to West.
    const nearPac = describeBusPosition(38.614, -89.8, route, 'b', RADIUS);
    expect(nearPac).toEqual({ kind: 'left', stop: B, next: C });
    const nearWest = describeBusPosition(38.618, -89.8, route, 'b', RADIUS);
    expect(nearWest).toEqual({ kind: 'left', stop: B, next: C });
  });

  it('with no visited stop yet, only says "near" the closest stop', () => {
    const pos = describeBusPosition(38.604, -89.8, route, null, RADIUS);
    expect(pos).toEqual({ kind: 'near', stop: A });
  });

  it('ignores a last-visited stop that is not on this route (route changed)', () => {
    const pos = describeBusPosition(38.604, -89.8, route, 'other-route-stop', RADIUS);
    expect(pos).toEqual({ kind: 'near', stop: A });
  });

  it('has no next stop on a one-stop route', () => {
    const pos = describeBusPosition(A.latitude, A.longitude, [A], null, RADIUS);
    expect(pos).toEqual({ kind: 'at', stop: A, next: null });
  });
});

describe('busPositionLabel', () => {
  it('labels each kind', () => {
    expect(busPositionLabel(null)).toBe('En route');
    expect(busPositionLabel({ kind: 'at', stop: A, next: B })).toBe('At Carnegie');
    expect(busPositionLabel({ kind: 'left', stop: A, next: B })).toBe('Left Carnegie');
    expect(busPositionLabel({ kind: 'near', stop: A })).toBe('Near Carnegie');
  });
});
