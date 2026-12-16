// backend/publicOrg.ts
//
// What the sign-in-free org endpoints (GET /orgs/by-id/:orgId, GET /orgs/:slug
// and GET /orgs/join/:code) return about an org. The app keeps the response as
// its OrgConfig (src/org/OrgContext.tsx) and refreshOrg() replaces the whole
// config with it, so this lists every OrgConfig field except ownerUid.
//
// An allowlist, not a blocklist (same rule as backend/publicMap.ts): a field
// added to the org doc later — billing IDs, SAML settings, contact details —
// stays private unless it's added here on purpose. Adding a field to OrgConfig
// that the app needs before sign-in means adding it here too.

import { toMillis } from './publicMap';

/** Org doc fields copied as-is. Keep in sync with OrgConfig in src/org/OrgContext.tsx. */
export const PUBLIC_ORG_FIELDS = [
  'orgId',
  'name',
  'slug',
  'logoUrl',
  'primaryColor',
  'authMethod',
  'allowedEmailDomains',
  'stops',
  'routes',
  'mapCenter',
  'mapBoundingBox',
  'timezone',
  'orgType',
  'subscriptionStatus',
  'subscriptionPlan',
  'limitOverrides',
  'dataAddonActive',
  'entitlements',
  'approved',
  'requireStopProximity',
  'reviewStatus',
  'rejectionReason',
  'breakSettings',
  'driversChooseRoute',
  'listed',
] as const;

/**
 * The org as the public endpoints may show it. trialEndsAt is sent as
 * trialEndsAtMs (epoch ms or null), the form OrgConfig stores, because a
 * Firestore Timestamp doesn't survive JSON in a usable shape.
 */
export function publicOrgFields(org: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const key of PUBLIC_ORG_FIELDS) {
    if (org[key] !== undefined) out[key] = org[key];
  }
  out.trialEndsAtMs = toMillis(org.trialEndsAt);
  return out;
}
