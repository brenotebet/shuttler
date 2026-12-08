// backend/publicMapFeed.ts
//
// Serves the public live map from memory. For each org someone is watching,
// the backend holds one Firestore listener on the org doc and, while the org's
// public map is allowed, one on its buses. Every request is answered from
// those listeners, so a thousand people on the map cost the same Firestore
// reads as one. Listeners for an org nobody has asked about for IDLE_MS are
// closed by sweep().
//
// Firestore is reached only through PublicMapSource, so this logic is tested
// with a fake source (see __tests__/backend.publicMapFeed.test.ts).

import {
  isPublicMapAllowed,
  isValidSlug,
  publicBusId,
  publicOrgConfig,
  toPublicBus,
  type PublicBus,
  type PublicOrgConfig,
} from './publicMap';

export type Unsubscribe = () => void;
export type BusDoc = { id: string; data: Record<string, any> };

export interface PublicMapSource {
  /** The orgId an orgSlugs doc points to, or null when there is none. */
  resolveSlug(slug: string): Promise<string | null>;
  /** Calls onData with the org doc (null if it doesn't exist) now and on every change. */
  watchOrg(orgId: string, onData: (data: Record<string, any> | null) => void, onError: (err: unknown) => void): Unsubscribe;
  /** Calls onDocs with every bus doc of the org now and on every change. */
  watchBuses(orgId: string, onDocs: (docs: BusDoc[]) => void, onError: (err: unknown) => void): Unsubscribe;
}

export type PublicLiveResponse = {
  org: PublicOrgConfig;
  buses: PublicBus[];
  serverTimeMs: number;
};

export type PublicMapFeedOptions = {
  /** Secret for the opaque bus IDs (see publicBusId). */
  idSecret: string;
  now?: () => number;
  /** Close an org's listeners after this long without a request. */
  idleMs?: number;
  /** How long a slug → orgId lookup is reused. */
  slugTtlMs?: number;
  /** Give up waiting for the first snapshot after this long. */
  firstSnapshotTimeoutMs?: number;
};

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (err: unknown) => void; settled: boolean };

function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (err: unknown) => void;
  const d: Partial<Deferred> = { settled: false };
  d.promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  // Nobody may be awaiting when a listener fails; don't crash the process.
  d.promise.catch(() => {});
  d.resolve = () => { if (!d.settled) { d.settled = true; resolve(); } };
  d.reject = (err) => { if (!d.settled) { d.settled = true; reject(err); } };
  return d as Deferred;
}

type Entry = {
  orgId: string;
  org: Record<string, any> | null;
  orgReady: Deferred;
  unsubOrg: Unsubscribe | null;
  buses: BusDoc[];
  busesReady: Deferred | null;
  unsubBuses: Unsubscribe | null;
  lastAccessMs: number;
};

export class PublicMapFeed {
  private readonly source: PublicMapSource;
  private readonly idSecret: string;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly slugTtlMs: number;
  private readonly firstSnapshotTimeoutMs: number;
  private readonly entries = new Map<string, Entry>();
  private readonly slugCache = new Map<string, { orgId: string | null; expiresAtMs: number }>();

  constructor(source: PublicMapSource, options: PublicMapFeedOptions) {
    if (!options.idSecret) throw new Error('PublicMapFeed needs an idSecret');
    this.source = source;
    this.idSecret = options.idSecret;
    this.now = options.now ?? Date.now;
    this.idleMs = options.idleMs ?? 10 * 60 * 1000;
    this.slugTtlMs = options.slugTtlMs ?? 5 * 60 * 1000;
    this.firstSnapshotTimeoutMs = options.firstSnapshotTimeoutMs ?? 10_000;
  }

  /**
   * The live map for a slug, or null when there is no public map for it
   * (unknown slug, map off, K-12, unlisted, inactive). The caller answers
   * null with a 404, so an org that exists but has the map off looks the
   * same as one that doesn't exist.
   */
  async getLive(rawSlug: string): Promise<PublicLiveResponse | null> {
    const slug = typeof rawSlug === 'string' ? rawSlug.toLowerCase() : '';
    if (!isValidSlug(slug)) return null;

    const orgId = await this.resolveSlug(slug);
    if (!orgId) return null;

    const entry = this.ensureEntry(orgId);
    entry.lastAccessMs = this.now();
    await this.withTimeout(entry.orgReady.promise);

    if (!isPublicMapAllowed(entry.org, this.now())) return null;

    this.ensureBuses(entry);
    if (entry.busesReady) await this.withTimeout(entry.busesReady.promise);

    const nowMs = this.now();
    const buses = entry.buses
      .map((b) => toPublicBus(publicBusId(this.idSecret, orgId, b.id), b.data, nowMs))
      .filter((b): b is PublicBus => b !== null);

    return { org: publicOrgConfig(slug, entry.org!), buses, serverTimeMs: nowMs };
  }

  /** Close listeners for orgs nobody asked about in idleMs. Call on a timer. */
  sweep(): void {
    const nowMs = this.now();
    for (const [orgId, entry] of this.entries) {
      if (nowMs - entry.lastAccessMs > this.idleMs) this.dropEntry(orgId);
    }
    for (const [slug, cached] of this.slugCache) {
      if (cached.expiresAtMs <= nowMs) this.slugCache.delete(slug);
    }
  }

  /** Close every listener (shutdown). */
  stopAll(): void {
    for (const orgId of Array.from(this.entries.keys())) this.dropEntry(orgId);
    this.slugCache.clear();
  }

  /** How many orgs have open listeners (for tests and logs). */
  get watchedOrgCount(): number {
    return this.entries.size;
  }

  private async resolveSlug(slug: string): Promise<string | null> {
    const nowMs = this.now();
    const cached = this.slugCache.get(slug);
    if (cached && cached.expiresAtMs > nowMs) return cached.orgId;
    const orgId = await this.source.resolveSlug(slug);
    this.slugCache.set(slug, { orgId, expiresAtMs: nowMs + this.slugTtlMs });
    return orgId;
  }

  private ensureEntry(orgId: string): Entry {
    const existing = this.entries.get(orgId);
    if (existing) return existing;

    const entry: Entry = {
      orgId,
      org: null,
      orgReady: deferred(),
      unsubOrg: null,
      buses: [],
      busesReady: null,
      unsubBuses: null,
      lastAccessMs: this.now(),
    };
    this.entries.set(orgId, entry);

    entry.unsubOrg = this.source.watchOrg(
      orgId,
      (data) => {
        entry.org = data;
        entry.orgReady.resolve();
        // Turning the map off (or the org lapsing) closes the bus listener
        // right away rather than when it next goes idle.
        if (!isPublicMapAllowed(data, this.now())) this.stopBuses(entry);
      },
      (err) => this.failEntry(orgId, err),
    );
    return entry;
  }

  private ensureBuses(entry: Entry): void {
    if (entry.unsubBuses) return;
    entry.busesReady = deferred();
    const ready = entry.busesReady;
    entry.unsubBuses = this.source.watchBuses(
      entry.orgId,
      (docs) => {
        entry.buses = docs;
        ready.resolve();
      },
      (err) => this.failEntry(entry.orgId, err),
    );
  }

  private stopBuses(entry: Entry): void {
    if (entry.unsubBuses) entry.unsubBuses();
    entry.unsubBuses = null;
    entry.busesReady = null;
    entry.buses = [];
  }

  /** A listener failed: forget the org so the next request starts fresh. */
  private failEntry(orgId: string, err: unknown): void {
    const entry = this.entries.get(orgId);
    if (!entry) return;
    entry.orgReady.reject(err);
    entry.busesReady?.reject(err);
    this.dropEntry(orgId);
  }

  private dropEntry(orgId: string): void {
    const entry = this.entries.get(orgId);
    if (!entry) return;
    this.entries.delete(orgId);
    this.stopBuses(entry);
    if (entry.unsubOrg) entry.unsubOrg();
    entry.unsubOrg = null;
  }

  private withTimeout(promise: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out waiting for Firestore')), this.firstSnapshotTimeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }
}
