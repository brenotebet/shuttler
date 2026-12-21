import { INACTIVITY_TIMEOUT_MS, shouldStopForInactivity } from '../src/utils/shiftInactivity';

describe('shouldStopForInactivity', () => {
  const t0 = 1_700_000_000_000;

  it('keeps the shift while the bus moved recently', () => {
    expect(shouldStopForInactivity(t0 + INACTIVITY_TIMEOUT_MS - 1, t0, false)).toBe(false);
  });

  it('ends the shift once the bus has not moved for the timeout', () => {
    expect(shouldStopForInactivity(t0 + INACTIVITY_TIMEOUT_MS, t0, false)).toBe(true);
  });

  it('never ends the shift during a break, however long', () => {
    expect(shouldStopForInactivity(t0 + 2 * INACTIVITY_TIMEOUT_MS, t0, true)).toBe(false);
  });
});
