// When to end a driver's shift because the bus stopped moving.

/** End the shift after this long without GPS movement. */
export const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Whether the shift should be auto-stopped for inactivity. Never during a
 * break: the bus is parked on purpose, and orgs can allow breaks longer than
 * the timeout. endBreak restarts the clock, so a long break isn't counted as
 * inactivity once it ends either.
 */
export function shouldStopForInactivity(nowMs: number, lastActivityMs: number, onBreak: boolean): boolean {
  if (onBreak) return false;
  return nowMs - lastActivityMs >= INACTIVITY_TIMEOUT_MS;
}
