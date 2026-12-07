// __tests__/utils.busReconcile.test.ts
import {
  busReconcileKey,
  isAbandonedOnlineBus,
  STARTUP_STALE_OFFLINE_MS,
} from '../src/utils/busReconcile';

const NOW = Date.UTC(2026, 11, 7, 14, 0, 0);
const ts = (ms: number) => ({ toMillis: () => ms });

describe('isAbandonedOnlineBus', () => {
  it('flags an online bus that stopped writing', () => {
    expect(isAbandonedOnlineBus({ online: true, updatedAt: ts(NOW - STARTUP_STALE_OFFLINE_MS - 1) }, NOW)).toBe(true);
    // An app killed days ago is still caught.
    expect(isAbandonedOnlineBus({ online: true, updatedAt: ts(NOW - 3 * 24 * 3600_000) }, NOW)).toBe(true);
  });

  it('leaves a bus that is still writing alone', () => {
    expect(isAbandonedOnlineBus({ online: true, updatedAt: ts(NOW - 15_000) }, NOW)).toBe(false);
    expect(isAbandonedOnlineBus({ online: true, updatedAt: ts(NOW - STARTUP_STALE_OFFLINE_MS) }, NOW)).toBe(false);
  });

  it('ignores buses that are already offline', () => {
    expect(isAbandonedOnlineBus({ online: false, updatedAt: ts(NOW - 3600_000) }, NOW)).toBe(false);
    expect(isAbandonedOnlineBus({ updatedAt: ts(NOW - 3600_000) }, NOW)).toBe(false);
    expect(isAbandonedOnlineBus(undefined, NOW)).toBe(false);
  });

  it('falls back to lastSeen and to ISO strings', () => {
    expect(isAbandonedOnlineBus({ online: true, lastSeen: ts(NOW - 10 * 60_000) }, NOW)).toBe(true);
    expect(isAbandonedOnlineBus({ online: true, updatedAt: new Date(NOW - 10 * 60_000).toISOString() }, NOW)).toBe(true);
    expect(isAbandonedOnlineBus({ online: true, updatedAt: new Date(NOW - 5_000).toISOString() }, NOW)).toBe(false);
  });

  it('leaves a doc with no readable timestamp alone', () => {
    expect(isAbandonedOnlineBus({ online: true }, NOW)).toBe(false);
    expect(isAbandonedOnlineBus({ online: true, updatedAt: 'not a date' }, NOW)).toBe(false);
  });
});

describe('busReconcileKey', () => {
  it('waits until the user, org and a driving role are all known', () => {
    // App launch: auth session and org are still loading.
    expect(busReconcileKey(null, '', null)).toBeNull();
    expect(busReconcileKey('u1', '', 'driver')).toBeNull();
    expect(busReconcileKey(null, 'org1', 'driver')).toBeNull();
    expect(busReconcileKey('u1', 'org1', null)).toBeNull();
    expect(busReconcileKey('u1', 'org1', 'driver')).toBe('org1/u1');
    expect(busReconcileKey('u1', 'org1', 'admin')).toBe('org1/u1');
  });

  it('skips riders, who never write a bus doc', () => {
    expect(busReconcileKey('u1', 'org1', 'student')).toBeNull();
    expect(busReconcileKey('u1', 'org1', 'parent')).toBeNull();
  });

  it('changes when the driver switches org or account', () => {
    expect(busReconcileKey('u1', 'org2', 'driver')).not.toBe(busReconcileKey('u1', 'org1', 'driver'));
    expect(busReconcileKey('u2', 'org1', 'driver')).not.toBe(busReconcileKey('u1', 'org1', 'driver'));
  });
});
