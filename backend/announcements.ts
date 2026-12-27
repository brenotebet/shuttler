// backend/announcements.ts
//
// Service alerts (orgs/{orgId}/announcements). An alert posted with a
// duration gets an expiresAt; the apps stop showing it after that, but its
// `active` flag stays true until someone clears it. Every rider's alert
// listener queries `active == true`, so without a sweep it downloads every
// timed alert ever posted, and the Alerts screen lists them all as "Expired".
// The backend clears them with these helpers (see POST /announcements).

import { toMillis } from './publicMap';

export type AnnouncementDoc = { id: string; data: Record<string, any> };

/** Whether an alert's expiresAt has passed. An alert without one never expires. */
export function isAnnouncementExpired(data: Record<string, any> | null | undefined, nowMs: number): boolean {
  const expiresAtMs = toMillis(data?.expiresAt);
  return expiresAtMs !== null && expiresAtMs <= nowMs;
}

/** IDs of the active alerts that have expired and should have active set to false. */
export function expiredAnnouncementIds(docs: AnnouncementDoc[], nowMs: number): string[] {
  return docs
    .filter((d) => d.data?.active === true && isAnnouncementExpired(d.data, nowMs))
    .map((d) => d.id);
}
