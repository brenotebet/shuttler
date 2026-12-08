// __tests__/backend.publicMap.test.ts
import {
  PUBLIC_BUS_MAX_AGE_MS,
  canEnablePublicMap,
  isPublicMapAllowed,
  isValidSlug,
  publicBusId,
  publicMapBlockReason,
  publicOrgConfig,
  toMillis,
  toPublicBus,
} from '../backend/publicMap';

const NOW = Date.UTC(2026, 11, 8, 17, 0, 0);

function org(overrides: Record<string, any> = {}): Record<string, any> {
  return {
    name: 'Test University',
    orgType: 'university',
    approved: true,
    reviewStatus: 'approved',
    subscriptionStatus: 'active',
    publicMap: { enabled: true },
    ...overrides,
  };
}

const ts = (ms: number) => ({ toMillis: () => ms });

describe('publicMapBlockReason', () => {
  it('allows an approved, listed, active org that turned the map on', () => {
    expect(publicMapBlockReason(org(), NOW)).toBeNull();
    expect(isPublicMapAllowed(org(), NOW)).toBe(true);
  });

  it('is off unless the org turned it on', () => {
    expect(publicMapBlockReason(org({ publicMap: undefined }), NOW)).toBe('not_enabled');
    expect(publicMapBlockReason(org({ publicMap: { enabled: false } }), NOW)).toBe('not_enabled');
    expect(publicMapBlockReason(org({ publicMap: { enabled: 'true' } }), NOW)).toBe('not_enabled');
  });

  it('never allows K-12, even when enabled', () => {
    expect(publicMapBlockReason(org({ orgType: 'k12' }), NOW)).toBe('org_type_not_allowed');
  });

  it('blocks unapproved, suspended and rejected orgs', () => {
    expect(publicMapBlockReason(org({ approved: false }), NOW)).toBe('not_approved');
    expect(publicMapBlockReason(org({ reviewStatus: 'suspended' }), NOW)).toBe('not_approved');
    expect(publicMapBlockReason(org({ reviewStatus: 'rejected' }), NOW)).toBe('not_approved');
  });

  it('blocks unlisted orgs, which are only findable by join code', () => {
    expect(publicMapBlockReason(org({ listed: false }), NOW)).toBe('unlisted');
  });

  it('blocks canceled, unpaid and expired-trial orgs', () => {
    expect(publicMapBlockReason(org({ subscriptionStatus: 'canceled' }), NOW)).toBe('inactive');
    expect(publicMapBlockReason(org({ subscriptionStatus: 'unpaid' }), NOW)).toBe('inactive');
    expect(publicMapBlockReason(org({ subscriptionStatus: 'trialing', trialEndsAt: ts(NOW - 1) }), NOW)).toBe('inactive');
    expect(publicMapBlockReason(org({ subscriptionStatus: 'trialing', trialEndsAt: ts(NOW + 60_000) }), NOW)).toBeNull();
    expect(publicMapBlockReason(org({ subscriptionStatus: 'past_due' }), NOW)).toBeNull();
  });

  it('treats a missing org as not found', () => {
    expect(publicMapBlockReason(null, NOW)).toBe('not_found');
    expect(isPublicMapAllowed(undefined, NOW)).toBe(false);
  });
});

describe('canEnablePublicMap', () => {
  it('refuses K-12 orgs', () => {
    expect(canEnablePublicMap(org({ orgType: 'k12' }))).toBe(false);
    expect(canEnablePublicMap(org())).toBe(true);
    expect(canEnablePublicMap(null)).toBe(false);
  });
});

describe('publicOrgConfig', () => {
  const full = org({
    slug: 'test-university',
    logoUrl: 'https://example.com/logo.png',
    primaryColor: '#0F9D8A',
    timezone: 'America/Chicago',
    mapCenter: { latitude: 38.6, longitude: -89.8 },
    mapBoundingBox: { ne: { latitude: 38.7, longitude: -89.7 }, sw: { latitude: 38.5, longitude: -89.9 } },
    stops: [
      { id: 's1', name: 'Library', latitude: 38.61, longitude: -89.81, notes: 'private' },
      { id: 's2', name: 'Broken', latitude: 'x', longitude: -89.8 },
    ],
    routes: [{ id: 'r1', name: 'Loop', stopIds: ['s1', 5], color: '#ff0000', path: 'abc', pathKey: 's1', schedule: {} }],
    samlConfig: { cert: 'secret' },
    stripeCustomerId: 'cus_123',
    adminUids: ['u1'],
    ownerUid: 'u1',
    founderEmail: 'founder@example.com',
    joinCode: 'K7Q4MX',
    allowedEmailDomains: ['example.edu'],
  });

  it('copies only the fields the map needs', () => {
    const config = publicOrgConfig('test-university', full);
    expect(Object.keys(config).sort()).toEqual(
      ['logoUrl', 'mapBoundingBox', 'mapCenter', 'name', 'primaryColor', 'routes', 'slug', 'stops', 'timezone'].sort(),
    );
    const json = JSON.stringify(config);
    for (const secret of ['secret', 'cus_123', 'u1', 'founder@example.com', 'K7Q4MX', 'example.edu', 'private']) {
      expect(json).not.toContain(secret);
    }
  });

  it('keeps valid stops and route fields only', () => {
    const config = publicOrgConfig('test-university', full);
    expect(config.stops).toEqual([{ id: 's1', name: 'Library', latitude: 38.61, longitude: -89.81 }]);
    expect(config.routes).toEqual([{ id: 'r1', name: 'Loop', stopIds: ['s1'], color: '#ff0000', path: 'abc' }]);
    expect(config.mapBoundingBox).toEqual(full.mapBoundingBox);
  });

  it('copes with a sparse org doc', () => {
    const config = publicOrgConfig('x', { name: 'X' });
    expect(config).toEqual({
      slug: 'x', name: 'X', logoUrl: null, primaryColor: null, timezone: null,
      mapCenter: null, mapBoundingBox: null, stops: [], routes: [],
    });
  });
});

describe('publicBusId', () => {
  it('is stable for the same bus and hides the uid', () => {
    const a = publicBusId('secret', 'org1', 'driverUid123');
    expect(a).toBe(publicBusId('secret', 'org1', 'driverUid123'));
    expect(a).toHaveLength(16);
    expect(a).not.toContain('driverUid123');
  });

  it('differs across buses, orgs and secrets', () => {
    const a = publicBusId('secret', 'org1', 'd1');
    expect(publicBusId('secret', 'org1', 'd2')).not.toBe(a);
    expect(publicBusId('secret', 'org2', 'd1')).not.toBe(a);
    expect(publicBusId('other', 'org1', 'd1')).not.toBe(a);
  });
});

describe('toPublicBus', () => {
  const live = {
    driverUid: 'driverUid123',
    latitude: 38.6,
    longitude: -89.8,
    online: true,
    onBreak: false,
    routeId: 'r1',
    occupancy: 'filling',
    updatedAt: ts(NOW - 5_000),
    breaksTakenThisShift: 2,
    sessionStartAt: ts(NOW - 3_600_000),
  };

  it('keeps only public fields', () => {
    expect(toPublicBus('pub1', live, NOW)).toEqual({
      id: 'pub1', latitude: 38.6, longitude: -89.8, routeId: 'r1',
      occupancy: 'filling', onBreak: false, updatedAtMs: NOW - 5_000,
    });
    expect(JSON.stringify(toPublicBus('pub1', live, NOW))).not.toContain('driverUid123');
  });

  it('hides offline buses and buses without a position', () => {
    expect(toPublicBus('p', { ...live, online: false }, NOW)).toBeNull();
    expect(toPublicBus('p', { ...live, latitude: undefined }, NOW)).toBeNull();
    expect(toPublicBus('p', null, NOW)).toBeNull();
  });

  it('hides buses that stopped updating', () => {
    expect(toPublicBus('p', { ...live, updatedAt: ts(NOW - PUBLIC_BUS_MAX_AGE_MS - 1) }, NOW)).toBeNull();
    expect(toPublicBus('p', { ...live, updatedAt: ts(NOW - PUBLIC_BUS_MAX_AGE_MS) }, NOW)).not.toBeNull();
    expect(toPublicBus('p', { ...live, updatedAt: undefined, lastSeen: undefined }, NOW)).toBeNull();
  });

  it('falls back to lastSeen and drops unknown occupancy values', () => {
    const bus = toPublicBus('p', { ...live, updatedAt: undefined, lastSeen: ts(NOW - 1_000), occupancy: 'weird' }, NOW);
    expect(bus?.updatedAtMs).toBe(NOW - 1_000);
    expect(bus?.occupancy).toBeNull();
  });
});

describe('toMillis', () => {
  it('reads Timestamps, Dates, numbers and ISO strings', () => {
    expect(toMillis(ts(123))).toBe(123);
    expect(toMillis(new Date(456))).toBe(456);
    expect(toMillis(789)).toBe(789);
    expect(toMillis('1970-01-01T00:00:01.000Z')).toBe(1000);
    expect(toMillis('nope')).toBeNull();
    expect(toMillis(null)).toBeNull();
  });
});

describe('isValidSlug', () => {
  it('accepts org slugs and rejects anything else', () => {
    expect(isValidSlug('mckendree')).toBe(true);
    expect(isValidSlug('test-university-2')).toBe(true);
    expect(isValidSlug('')).toBe(false);
    expect(isValidSlug('-leading')).toBe(false);
    expect(isValidSlug('../etc')).toBe(false);
    expect(isValidSlug('UPPER')).toBe(false);
    expect(isValidSlug('a'.repeat(65))).toBe(false);
  });
});
