// __tests__/backend.publicOrg.test.ts
// Tests for the allowlist behind the sign-in-free org endpoints
// (GET /orgs/by-id/:orgId, GET /orgs/:slug, GET /orgs/join/:code).

import fs from 'fs';
import path from 'path';
import { PUBLIC_ORG_FIELDS, publicOrgFields } from '../backend/publicOrg';

const fullOrgDoc = {
  orgId: 'org1',
  name: 'Test University',
  slug: 'test-university',
  logoUrl: 'https://example.com/logo.png',
  primaryColor: '#123456',
  authMethod: 'email',
  allowedEmailDomains: ['test.edu'],
  stops: [{ id: 's1', name: 'Library', latitude: 1, longitude: 2 }],
  routes: [{ id: 'r1', name: 'Loop', stopIds: ['s1'], schedule: { monday: { isOpen: true } } }],
  mapCenter: { latitude: 1, longitude: 2 },
  mapBoundingBox: { ne: { latitude: 2, longitude: 3 }, sw: { latitude: 0, longitude: 1 } },
  timezone: 'America/Chicago',
  orgType: 'university',
  subscriptionStatus: 'active',
  subscriptionPlan: 'campus',
  limitOverrides: { maxVehicles: 20 },
  dataAddonActive: true,
  entitlements: { aiAssistant: true, basicExport: true, dataApi: true, extendedRetention: true, scheduledExports: false },
  approved: true,
  requireStopProximity: true,
  reviewStatus: 'approved',
  rejectionReason: null,
  breakSettings: { enabled: true, maxMinutes: 15, breaksPerShift: 1 },
  driversChooseRoute: false,
  listed: false,
  trialEndsAt: { toMillis: () => 1_700_000_000_000 },
  // Never public:
  samlConfig: { idpEntityId: 'x', idpSsoUrl: 'y', idpSigningCert: 'z' },
  stripeCustomerId: 'cus_123',
  stripeSubscriptionId: 'sub_123',
  dataAddonSubscriptionId: 'sub_456',
  adminUids: ['admin1'],
  founderEmail: 'founder@test.edu',
  ownerUid: 'admin1',
  joinCode: 'ABC234',
  publicMap: { enabled: true },
  currentPeriodEnd: 1_800_000_000_000,
  agreedToTermsAt: { toMillis: () => 1 },
  createdAt: { toMillis: () => 1 },
  updatedAt: { toMillis: () => 2 },
  someFieldAddedLater: 'secret',
};

describe('publicOrgFields', () => {
  it('copies every allowlisted field unchanged', () => {
    const out = publicOrgFields(fullOrgDoc);
    for (const key of PUBLIC_ORG_FIELDS) {
      expect(out[key]).toEqual((fullOrgDoc as any)[key]);
    }
  });

  it('leaves out secrets, billing IDs, the join code and fields it does not know', () => {
    const out = publicOrgFields(fullOrgDoc);
    for (const key of [
      'samlConfig', 'stripeCustomerId', 'stripeSubscriptionId', 'dataAddonSubscriptionId',
      'adminUids', 'founderEmail', 'ownerUid', 'joinCode', 'publicMap', 'currentPeriodEnd',
      'agreedToTermsAt', 'createdAt', 'updatedAt', 'trialEndsAt', 'someFieldAddedLater',
    ]) {
      expect(out).not.toHaveProperty(key);
    }
  });

  it('sends the trial end as epoch ms, or null when there is none', () => {
    expect(publicOrgFields(fullOrgDoc).trialEndsAtMs).toBe(1_700_000_000_000);
    expect(publicOrgFields({ orgId: 'org1' }).trialEndsAtMs).toBeNull();
  });

  it('omits fields the org doc does not have, rather than sending undefined', () => {
    const out = publicOrgFields({ orgId: 'org1', name: 'Bare' });
    expect(Object.keys(out).sort()).toEqual(['name', 'orgId', 'trialEndsAtMs']);
  });

  it('keeps a stored null (e.g. no rejection reason)', () => {
    expect(publicOrgFields({ rejectionReason: null })).toHaveProperty('rejectionReason', null);
  });
});

// refreshOrg() in src/org/OrgContext.tsx replaces the app's whole OrgConfig
// with this response, so a field missing here vanishes from the app.
describe('PUBLIC_ORG_FIELDS and the app', () => {
  it('covers every OrgConfig field except ownerUid', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'org', 'OrgContext.tsx'), 'utf8');
    const body = source.match(/export type OrgConfig = \{([\s\S]*?)\n\};/);
    expect(body).not.toBeNull();
    const keys = Array.from(body![1].matchAll(/^ {2}(\w+)\??:/gm), (m) => m[1]);
    expect(keys.length).toBeGreaterThan(10);

    const sent = new Set<string>([...PUBLIC_ORG_FIELDS, 'trialEndsAtMs']);
    const missing = keys.filter((k) => k !== 'ownerUid' && !sent.has(k));
    expect(missing).toEqual([]);
  });
});
