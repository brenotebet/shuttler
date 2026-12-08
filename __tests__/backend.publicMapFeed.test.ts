// __tests__/backend.publicMapFeed.test.ts
import { PublicMapFeed, type BusDoc, type PublicMapSource } from '../backend/publicMapFeed';

const NOW = Date.UTC(2026, 11, 8, 17, 0, 0);
const ts = (ms: number) => ({ toMillis: () => ms });

const ORG = {
  name: 'Test University',
  orgType: 'university',
  approved: true,
  subscriptionStatus: 'active',
  publicMap: { enabled: true },
  stops: [],
  routes: [],
};

const BUS: BusDoc = {
  id: 'driverUid1',
  data: { online: true, latitude: 1, longitude: 2, updatedAt: ts(NOW - 1000), routeId: null },
};

/** A Firestore stand-in that answers listeners right away and counts them. */
class FakeSource implements PublicMapSource {
  slugs: Record<string, string> = { 'test-university': 'org1' };
  orgs: Record<string, Record<string, any> | null> = { org1: { ...ORG } };
  buses: Record<string, BusDoc[]> = { org1: [BUS] };
  slugLookups = 0;
  orgWatchers = new Map<string, (d: Record<string, any> | null) => void>();
  busWatchers = new Map<string, (docs: BusDoc[]) => void>();
  orgErrors = new Map<string, (err: unknown) => void>();
  openBusListeners = 0;
  openOrgListeners = 0;

  async resolveSlug(slug: string) {
    this.slugLookups += 1;
    return this.slugs[slug] ?? null;
  }

  watchOrg(orgId: string, onData: (d: Record<string, any> | null) => void, onError: (e: unknown) => void) {
    this.openOrgListeners += 1;
    this.orgWatchers.set(orgId, onData);
    this.orgErrors.set(orgId, onError);
    onData(this.orgs[orgId] ?? null);
    return () => { this.openOrgListeners -= 1; this.orgWatchers.delete(orgId); };
  }

  watchBuses(orgId: string, onDocs: (docs: BusDoc[]) => void) {
    this.openBusListeners += 1;
    this.busWatchers.set(orgId, onDocs);
    onDocs(this.buses[orgId] ?? []);
    return () => { this.openBusListeners -= 1; this.busWatchers.delete(orgId); };
  }
}

function makeFeed(source: FakeSource, clock = { now: NOW }) {
  return new PublicMapFeed(source, { idSecret: 's3cret', now: () => clock.now, idleMs: 60_000, slugTtlMs: 30_000 });
}

describe('PublicMapFeed', () => {
  it('serves the org config and live buses without the driver uid', async () => {
    const source = new FakeSource();
    const live = await makeFeed(source).getLive('test-university');
    expect(live?.org.name).toBe('Test University');
    expect(live?.buses).toHaveLength(1);
    expect(live?.buses[0].id).not.toBe('driverUid1');
    expect(JSON.stringify(live)).not.toContain('driverUid1');
    expect(live?.serverTimeMs).toBe(NOW);
  });

  it('accepts the slug in any case', async () => {
    expect(await makeFeed(new FakeSource()).getLive('Test-University')).not.toBeNull();
  });

  it('opens one set of listeners however many requests come in', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    await Promise.all(Array.from({ length: 50 }, () => feed.getLive('test-university')));
    expect(source.openOrgListeners).toBe(1);
    expect(source.openBusListeners).toBe(1);
    expect(source.slugLookups).toBeLessThanOrEqual(50);
    await feed.getLive('test-university');
    const lookups = source.slugLookups;
    await feed.getLive('test-university');
    expect(source.slugLookups).toBe(lookups);
  });

  it('reflects bus updates pushed by the listener', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    await feed.getLive('test-university');
    source.busWatchers.get('org1')!([{ ...BUS, data: { ...BUS.data, latitude: 5 } }]);
    expect((await feed.getLive('test-university'))?.buses[0].latitude).toBe(5);
  });

  it('returns null for unknown or invalid slugs without opening listeners', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    expect(await feed.getLive('nope')).toBeNull();
    expect(await feed.getLive('../x')).toBeNull();
    expect(source.openOrgListeners).toBe(0);
  });

  it('returns null and never watches buses when the map is off', async () => {
    const source = new FakeSource();
    source.orgs.org1 = { ...ORG, publicMap: { enabled: false } };
    const feed = makeFeed(source);
    expect(await feed.getLive('test-university')).toBeNull();
    expect(source.openBusListeners).toBe(0);
  });

  it('never serves a K-12 org', async () => {
    const source = new FakeSource();
    source.orgs.org1 = { ...ORG, orgType: 'k12' };
    expect(await makeFeed(source).getLive('test-university')).toBeNull();
    expect(source.openBusListeners).toBe(0);
  });

  it('closes the bus listener as soon as the map is turned off', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    await feed.getLive('test-university');
    expect(source.openBusListeners).toBe(1);
    source.orgWatchers.get('org1')!({ ...ORG, publicMap: { enabled: false } });
    expect(source.openBusListeners).toBe(0);
    expect(await feed.getLive('test-university')).toBeNull();
  });

  it('closes idle listeners on sweep and keeps busy ones', async () => {
    const source = new FakeSource();
    source.slugs['other'] = 'org2';
    source.orgs.org2 = { ...ORG };
    const clock = { now: NOW };
    const feed = makeFeed(source, clock);
    await feed.getLive('test-university');
    clock.now += 50_000;
    await feed.getLive('other');
    clock.now += 20_000; // org1 idle 70s, org2 idle 20s
    feed.sweep();
    expect(feed.watchedOrgCount).toBe(1);
    expect(source.openOrgListeners).toBe(1);
    expect(source.openBusListeners).toBe(1);
  });

  it('starts over after a listener error', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    await feed.getLive('test-university');
    source.orgErrors.get('org1')!(new Error('permission denied'));
    expect(feed.watchedOrgCount).toBe(0);
    expect(source.openBusListeners).toBe(0);
    expect(await feed.getLive('test-university')).not.toBeNull();
  });

  it('stopAll closes everything', async () => {
    const source = new FakeSource();
    const feed = makeFeed(source);
    await feed.getLive('test-university');
    feed.stopAll();
    expect(source.openOrgListeners).toBe(0);
    expect(source.openBusListeners).toBe(0);
  });

  it('requires a secret for bus IDs', () => {
    expect(() => new PublicMapFeed(new FakeSource(), { idSecret: '' })).toThrow();
  });
});
