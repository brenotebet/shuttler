// backend/publicMap.ts
//
// Pure helpers for the public live map (GET /public/live/:slug, served to
// live.shuttler.net). The map needs no sign-in, so everything that leaves
// the backend through it goes through these functions: an allowlist of org
// fields, and bus positions with the driver's identity removed.
//
// Privacy rules this file enforces:
// - The org must opt in (publicMap.enabled), be approved, listed and active.
// - K-12 orgs can never have a public map: those buses carry children.
// - A bus is only shown while its driver is sharing and has written recently.
// - The driver's uid (the bus doc's ID) is replaced by an opaque ID.

import crypto from 'crypto';
import { isOrgListed } from './joinCode';
import { isTrialExpired } from './billingPolicy';

/** A bus that hasn't written its position for this long is left off the map. */
export const PUBLIC_BUS_MAX_AGE_MS = 2 * 60 * 1000;

/** Org types that may never have a public live map. */
export const PUBLIC_MAP_BLOCKED_ORG_TYPES = ['k12'];

const ACTIVE_SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due'];

export type PublicBus = {
  id: string;
  latitude: number;
  longitude: number;
  routeId: string | null;
  occupancy: 'open' | 'filling' | 'full' | null;
  onBreak: boolean;
  /** When the driver's phone last wrote this position (server clock, epoch ms). */
  updatedAtMs: number;
};

export type PublicStop = { id: string; name: string; latitude: number; longitude: number };

export type PublicRoute = {
  id: string;
  name: string;
  stopIds: string[];
  color: string | null;
  /** Encoded road-following polyline, when Org Setup computed one. */
  path: string | null;
};

export type PublicOrgConfig = {
  slug: string;
  name: string;
  logoUrl: string | null;
  primaryColor: string | null;
  timezone: string | null;
  mapCenter: { latitude: number; longitude: number } | null;
  mapBoundingBox: {
    ne: { latitude: number; longitude: number };
    sw: { latitude: number; longitude: number };
  } | null;
  stops: PublicStop[];
  routes: PublicRoute[];
};

/**
 * Milliseconds since epoch from a Firestore Timestamp, a Date, a number or an
 * ISO string. Null when the value isn't a usable time.
 */
export function toMillis(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof (value as any).toMillis === 'function') {
    const ms = (value as any).toMillis();
    return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
  }
  return null;
}

/** Why an org has no public map, or null when it may have one. */
export function publicMapBlockReason(
  org: Record<string, any> | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (!org) return 'not_found';
  if (PUBLIC_MAP_BLOCKED_ORG_TYPES.includes(org.orgType)) return 'org_type_not_allowed';
  if (org.publicMap?.enabled !== true) return 'not_enabled';
  if (org.approved !== true) return 'not_approved';
  if (org.reviewStatus === 'suspended' || org.reviewStatus === 'rejected') return 'not_approved';
  if (!isOrgListed(org)) return 'unlisted';
  if (!ACTIVE_SUBSCRIPTION_STATUSES.includes(org.subscriptionStatus)) return 'inactive';
  if (isTrialExpired(org.subscriptionStatus, toMillis(org.trialEndsAt), nowMs)) return 'inactive';
  return null;
}

export function isPublicMapAllowed(org: Record<string, any> | null | undefined, nowMs: number = Date.now()): boolean {
  return publicMapBlockReason(org, nowMs) === null;
}

/**
 * Whether a super admin may turn the public map on for this org. Turning it
 * off is always allowed.
 */
export function canEnablePublicMap(org: Record<string, any> | null | undefined): boolean {
  return !!org && !PUBLIC_MAP_BLOCKED_ORG_TYPES.includes(org.orgType);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function stringOrNull(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function latLngOrNull(v: any): { latitude: number; longitude: number } | null {
  return v && isFiniteNumber(v.latitude) && isFiniteNumber(v.longitude)
    ? { latitude: v.latitude, longitude: v.longitude }
    : null;
}

/**
 * The org fields the public map needs, copied one by one. An allowlist, not
 * a blocklist: a field added to the org doc later stays private by default.
 */
export function publicOrgConfig(slug: string, org: Record<string, any>): PublicOrgConfig {
  const stops: PublicStop[] = (Array.isArray(org.stops) ? org.stops : [])
    .filter((s: any) => s && typeof s.id === 'string' && isFiniteNumber(s.latitude) && isFiniteNumber(s.longitude))
    .map((s: any) => ({
      id: s.id,
      name: typeof s.name === 'string' ? s.name : '',
      latitude: s.latitude,
      longitude: s.longitude,
    }));

  const routes: PublicRoute[] = (Array.isArray(org.routes) ? org.routes : [])
    .filter((r: any) => r && typeof r.id === 'string')
    .map((r: any) => ({
      id: r.id,
      name: typeof r.name === 'string' ? r.name : '',
      stopIds: Array.isArray(r.stopIds) ? r.stopIds.filter((id: unknown) => typeof id === 'string') : [],
      color: stringOrNull(r.color),
      path: stringOrNull(r.path),
    }));

  const ne = latLngOrNull(org.mapBoundingBox?.ne);
  const sw = latLngOrNull(org.mapBoundingBox?.sw);

  return {
    slug,
    name: typeof org.name === 'string' ? org.name : '',
    logoUrl: stringOrNull(org.logoUrl),
    primaryColor: stringOrNull(org.primaryColor),
    timezone: stringOrNull(org.timezone),
    mapCenter: latLngOrNull(org.mapCenter),
    mapBoundingBox: ne && sw ? { ne, sw } : null,
    stops,
    routes,
  };
}

/**
 * An opaque, stable ID for a bus: the same driver keeps the same ID while the
 * secret is unchanged (so the map can animate the marker), but the uid can't
 * be read back from it.
 */
export function publicBusId(secret: string, orgId: string, busDocId: string): string {
  return crypto.createHmac('sha256', secret).update(`${orgId}/${busDocId}`).digest('hex').slice(0, 16);
}

/**
 * A bus doc as the public map may show it, or null when it must not appear:
 * offline, without a position, or not updated in PUBLIC_BUS_MAX_AGE_MS.
 */
export function toPublicBus(
  publicId: string,
  data: Record<string, any> | null | undefined,
  nowMs: number,
): PublicBus | null {
  if (!data || data.online !== true) return null;
  if (!isFiniteNumber(data.latitude) || !isFiniteNumber(data.longitude)) return null;

  const updatedAtMs = toMillis(data.updatedAt) ?? toMillis(data.lastSeen);
  if (updatedAtMs == null || nowMs - updatedAtMs > PUBLIC_BUS_MAX_AGE_MS) return null;

  const occupancy = data.occupancy === 'open' || data.occupancy === 'filling' || data.occupancy === 'full'
    ? data.occupancy
    : null;

  return {
    id: publicId,
    latitude: data.latitude,
    longitude: data.longitude,
    routeId: typeof data.routeId === 'string' ? data.routeId : null,
    occupancy,
    onBreak: data.onBreak === true,
    updatedAtMs,
  };
}

/** Slugs come from org names: lowercase letters, digits and dashes. */
export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);
}
