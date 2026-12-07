// src/utils/busReconcile.ts
// Cleanup for a bus doc left "online" by a driver app that was closed or
// crashed mid-shift. stopSharing() normally marks the bus offline and clears
// its position. When the app is killed instead, nothing does, so the doc keeps
// online: true and the driver's last precise position, readable by every org
// member. The driver app clears it the next time that driver is signed in.

/**
 * A bus doc still marked online whose last write is older than this was left
 * behind by an app that stopped writing. A sharing driver writes at least
 * every 15 s (heartbeat), so this can't catch a live shift.
 */
export const STARTUP_STALE_OFFLINE_MS = 2 * 60 * 1000;

function toMs(value: any): number | null {
  const fromTimestamp = typeof value?.toMillis === 'function' ? value.toMillis() : null;
  if (typeof fromTimestamp === 'number' && !Number.isNaN(fromTimestamp)) return fromTimestamp;
  if (typeof value === 'string') {
    const parsed = new Date(value).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/**
 * Whether this bus doc is still marked online but hasn't been written for
 * STARTUP_STALE_OFFLINE_MS. A doc with no readable timestamp is left alone.
 */
export function isAbandonedOnlineBus(data: any, nowMs: number): boolean {
  if (data?.online !== true) return false;
  const lastWriteMs = toMs(data?.updatedAt) ?? toMs(data?.lastSeen);
  if (lastWriteMs === null) return false;
  return nowMs - lastWriteMs > STARTUP_STALE_OFFLINE_MS;
}

/**
 * Key for "this driver's bus in this org has been checked". Null until the
 * user, org and a driving role (driver or admin) are all known: the location
 * provider mounts at app launch, before any of them have loaded.
 */
export function busReconcileKey(
  uid: string | null | undefined,
  orgId: string | null | undefined,
  role: string | null | undefined,
): string | null {
  if (!uid || !orgId) return null;
  if (role !== 'driver' && role !== 'admin') return null;
  return `${orgId}/${uid}`;
}
