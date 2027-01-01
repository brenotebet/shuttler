// __tests__/utils.riderBusLocations.test.ts
import {
  keepBusLocationsIfUnchanged,
  sameRiderBusLocation,
  type RiderBusLocationFields,
} from '../src/utils/riderBusLocations';
import { HEARTBEAT_INTERVAL_MS } from '../src/utils/busMotion';
import { FRESHNESS_WINDOW_SECONDS } from '../src/constants/stops';

const T0 = Date.UTC(2027, 0, 4, 14, 0, 0);

const bus = (over: Partial<RiderBusLocationFields> = {}): RiderBusLocationFields => ({
  latitude: 38.6045,
  longitude: -89.8127,
  lastUpdated: new Date(T0),
  isFresh: true,
  onBreak: false,
  occupancy: 'open',
  breakEndsAtMs: null,
  ...over,
});

describe('sameRiderBusLocation', () => {
  it('treats an identical snapshot as unchanged', () => {
    expect(sameRiderBusLocation(bus(), bus())).toBe(true);
  });

  it('treats a heartbeat (same position, newer time) as a change', () => {
    expect(sameRiderBusLocation(bus(), bus({ lastUpdated: new Date(T0 + HEARTBEAT_INTERVAL_MS) }))).toBe(false);
  });

  it('notices a move, break, occupancy or break-end change', () => {
    expect(sameRiderBusLocation(bus(), bus({ latitude: 38.6049 }))).toBe(false);
    expect(sameRiderBusLocation(bus(), bus({ longitude: -89.813 }))).toBe(false);
    expect(sameRiderBusLocation(bus(), bus({ isFresh: false }))).toBe(false);
    expect(sameRiderBusLocation(bus(), bus({ onBreak: true }))).toBe(false);
    expect(sameRiderBusLocation(bus(), bus({ occupancy: 'full' }))).toBe(false);
    expect(sameRiderBusLocation(bus(), bus({ breakEndsAtMs: T0 + 600_000 }))).toBe(false);
  });
});

describe('keepBusLocationsIfUnchanged', () => {
  it('keeps the previous object when no bus changed', () => {
    const prev = { a: bus(), b: bus({ latitude: 38.61 }) };
    const next = { a: bus(), b: bus({ latitude: 38.61 }) };
    expect(keepBusLocationsIfUnchanged(prev, next)).toBe(prev);
  });

  it('takes the new object when a bus came online or went away', () => {
    const prev = { a: bus() };
    const added = { a: bus(), b: bus() };
    expect(keepBusLocationsIfUnchanged(prev, added)).toBe(added);
    const swapped = { b: bus() };
    expect(keepBusLocationsIfUnchanged(prev, swapped)).toBe(swapped);
  });

  it('keeps a parked bus fresh across heartbeats past the freshness window', () => {
    // The driver parks at T0 and the app re-sends the same position every
    // heartbeat. The rider's state must follow the heartbeat's time, or the
    // bus is dropped FRESHNESS_WINDOW_SECONDS after it parked.
    let state: Record<string, RiderBusLocationFields> = { a: bus() };
    const endMs = T0 + (FRESHNESS_WINDOW_SECONDS + 60) * 1000;
    for (let t = T0 + HEARTBEAT_INTERVAL_MS; t <= endMs; t += HEARTBEAT_INTERVAL_MS) {
      state = keepBusLocationsIfUnchanged(state, { a: bus({ lastUpdated: new Date(t) }) });
    }
    const ageSeconds = (endMs - state.a.lastUpdated.getTime()) / 1000;
    expect(ageSeconds).toBeLessThan(FRESHNESS_WINDOW_SECONDS);
    expect(ageSeconds * 1000).toBeLessThan(HEARTBEAT_INTERVAL_MS);
  });
});
