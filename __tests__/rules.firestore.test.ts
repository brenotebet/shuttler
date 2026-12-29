// __tests__/rules.firestore.test.ts
// Firestore security rules tests — run with `npm run test:rules` (needs the
// Firestore emulator; see jest.rules.config.js).

import { readFileSync } from 'fs';
import path from 'path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  addDoc, collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, setLogLevel, Timestamp, updateDoc, where,
} from 'firebase/firestore';

let env: RulesTestEnvironment;

// A signed-in client whose session came from the given Firebase provider:
// 'custom' is /saml/exchange (SSO), 'password' email/password, etc.
// Email is verified unless emailVerified: false is passed.
function as(
  uid: string,
  provider: 'custom' | 'password' | 'google.com' | 'apple.com' | 'phone' = 'password',
  { emailVerified = true }: { emailVerified?: boolean } = {},
) {
  return env.authenticatedContext(uid, {
    firebase: { sign_in_provider: provider },
    email_verified: emailVerified,
  } as any).firestore();
}

function stopRequest(studentUid: string, orgId: string) {
  return { studentUid, orgId, stopId: 'stop1', status: 'pending', createdAt: serverTimestamp() };
}

beforeAll(async () => {
  // Every assertFails logs a PERMISSION_DENIED warning — expected noise.
  setLogLevel('error');
  env = await initializeTestEnvironment({
    projectId: 'demo-shuttler',
    firestore: { rules: readFileSync(path.join(__dirname, '../firestore.rules'), 'utf8') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const member = (orgId: string, uid: string, role: string) =>
      setDoc(doc(db, 'orgs', orgId, 'users', uid), { uid, orgId, role, email: `${uid}@school.edu` });

    await setDoc(doc(db, 'orgs/emailOrg'), { authMethod: 'email', subscriptionStatus: 'active' });
    await member('emailOrg', 'student', 'student');
    await member('emailOrg', 'driver', 'driver');
    await member('emailOrg', 'admin', 'admin');

    await setDoc(doc(db, 'orgs/ssoOrg'), { authMethod: 'saml', subscriptionStatus: 'active' });
    await member('ssoOrg', 'ssoStudent', 'student');
    await member('ssoOrg', 'ssoAdmin', 'admin');
    // A pre-SSO email/password admin account that never signed in with SSO.
    await member('ssoOrg', 'legacyAdmin', 'admin');

    await setDoc(doc(db, 'orgs/emailOrg/stopRequests/req1'), stopRequest('student', 'emailOrg'));

    // K-12 phone org with two parents, each with a child profile.
    await setDoc(doc(db, 'orgs/k12Org'), { authMethod: 'phone', orgType: 'k12', subscriptionStatus: 'active' });
    await member('k12Org', 'parentA', 'parent');
    await member('k12Org', 'parentB', 'parent');
    await member('k12Org', 'k12Driver', 'driver');
    await member('k12Org', 'k12Student', 'student');
    await setDoc(doc(db, 'orgs/k12Org/users/parentA/children/kidA'), { name: 'Ana', grade: '3' });
    await setDoc(doc(db, 'orgs/k12Org/stopRequests/reqA'), {
      ...stopRequest('parentA', 'k12Org'), childName: 'Ana', childGrade: '3',
    });
    // New K-12 members wait for an admin; declined ones stay locked out.
    await setDoc(doc(db, 'orgs/k12Org/users/pendingParent'), {
      uid: 'pendingParent', orgId: 'k12Org', role: 'parent', approvalStatus: 'pending', phone: '+15555550100',
    });
    await setDoc(doc(db, 'orgs/k12Org/users/declinedParent'), {
      uid: 'declinedParent', orgId: 'k12Org', role: 'parent', approvalStatus: 'declined',
    });
    await member('k12Org', 'k12Admin', 'admin');
  });
});

describe('membership', () => {
  it('a client can never create its own membership, in any org', async () => {
    for (const [orgId, provider] of [['emailOrg', 'google.com'], ['ssoOrg', 'google.com'], ['emailOrg', 'password']] as const) {
      await assertFails(setDoc(doc(as('stranger', provider), 'orgs', orgId, 'users', 'stranger'), {
        uid: 'stranger', orgId, role: 'student',
      }));
    }
  });

  it('a member can update their own profile', async () => {
    await assertSucceeds(updateDoc(doc(as('student'), 'orgs/emailOrg/users/student'), {
      displayName: 'Sam Student', notificationPrefs: { newRequest: false },
    }));
  });

  it('a member cannot change their role, email or SSO link fields', async () => {
    const ref = doc(as('student'), 'orgs/emailOrg/users/student');
    await assertFails(updateDoc(ref, { role: 'admin' }));
    await assertFails(updateDoc(ref, { email: 'admin@school.edu' }));
    await assertFails(updateDoc(ref, { ssoLinkedFrom: ['admin'] }));
  });

  it('a member cannot move their membership to another org or rewrite their uid', async () => {
    const ref = doc(as('student'), 'orgs/emailOrg/users/student');
    await assertFails(updateDoc(ref, { orgId: 'ssoOrg' }));
    await assertFails(updateDoc(ref, { uid: 'admin' }));
  });

  it("a member cannot edit someone else's membership; an admin may only set defaultRouteId", async () => {
    await assertFails(updateDoc(doc(as('student'), 'orgs/emailOrg/users/driver'), { displayName: 'x' }));
    await assertFails(updateDoc(doc(as('admin'), 'orgs/emailOrg/users/student'), { role: 'admin' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg/users/student'), { defaultRouteId: 'r1' }));
  });

  it("an admin can list the org's staff (the dashboard's query); other members cannot", async () => {
    const staff = (uid: string) =>
      getDocs(query(collection(as(uid), 'orgs/emailOrg/users'), where('role', 'in', ['driver', 'admin'])));
    const snap = await assertSucceeds(staff('admin'));
    expect(snap.docs.map((d) => d.id).sort()).toEqual(['admin', 'driver']);
    await assertFails(staff('driver'));
    await assertFails(staff('student'));
  });
});

describe('org slugs', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), 'orgSlugs/hidden-school'), { orgId: 'k12Org', name: 'Hidden School', authMethod: 'phone' }),
    );
  });

  it('nobody can list or read them directly, signed in or not (the backend serves the org list)', async () => {
    const anon = env.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(anon, 'orgSlugs')));
    await assertFails(getDoc(doc(anon, 'orgSlugs/hidden-school')));
    await assertFails(getDocs(collection(as('student'), 'orgSlugs')));
    await assertFails(getDoc(doc(as('admin'), 'orgSlugs/hidden-school')));
  });

  it('nobody can write them', async () => {
    await assertFails(setDoc(doc(as('admin'), 'orgSlugs/emailorg'), { orgId: 'emailOrg' }));
  });
});

describe('K-12 parents', () => {
  const parent = (uid: string) => as(uid, 'phone');

  it("a parent manages only their own children's profiles", async () => {
    await assertSucceeds(getDoc(doc(parent('parentA'), 'orgs/k12Org/users/parentA/children/kidA')));
    await assertSucceeds(addDoc(collection(parent('parentA'), 'orgs/k12Org/users/parentA/children'), { name: 'Ben' }));
    await assertFails(getDoc(doc(parent('parentB'), 'orgs/k12Org/users/parentA/children/kidA')));
    await assertFails(addDoc(collection(parent('parentB'), 'orgs/k12Org/users/parentA/children'), { name: 'Eve' }));
  });

  it('non-parents cannot read or create children profiles, even staff', async () => {
    await assertFails(getDoc(doc(as('k12Driver', 'password'), 'orgs/k12Org/users/parentA/children/kidA')));
    await assertFails(addDoc(collection(as('k12Student', 'phone'), 'orgs/k12Org/users/k12Student/children'), { name: 'X' }));
  });

  it("a parent sees only their own stop requests; drivers see the child's name to pick them up", async () => {
    await assertSucceeds(getDoc(doc(parent('parentA'), 'orgs/k12Org/stopRequests/reqA')));
    await assertFails(getDoc(doc(parent('parentB'), 'orgs/k12Org/stopRequests/reqA')));
    await assertSucceeds(getDoc(doc(as('k12Driver', 'password'), 'orgs/k12Org/stopRequests/reqA')));
  });

  it('a parent cannot request a stop as someone else, or cancel another parent\'s request', async () => {
    await assertFails(addDoc(collection(parent('parentB'), 'orgs/k12Org/stopRequests'), stopRequest('parentA', 'k12Org')));
    await assertFails(updateDoc(doc(parent('parentB'), 'orgs/k12Org/stopRequests/reqA'), { status: 'cancelled' }));
    await assertSucceeds(updateDoc(doc(parent('parentA'), 'orgs/k12Org/stopRequests/reqA'), { status: 'cancelled' }));
  });

  it('a parent cannot promote themselves or read other members', async () => {
    await assertFails(updateDoc(doc(parent('parentA'), 'orgs/k12Org/users/parentA'), { role: 'admin' }));
    await assertFails(updateDoc(doc(parent('parentA'), 'orgs/k12Org/users/parentA'), { role: 'driver' }));
    await assertFails(getDoc(doc(parent('parentA'), 'orgs/k12Org/users/parentB')));
  });
});

describe('email org', () => {
  it('members can read the org; non-members cannot', async () => {
    await assertSucceeds(getDoc(doc(as('student'), 'orgs/emailOrg')));
    await assertFails(getDoc(doc(as('stranger'), 'orgs/emailOrg')));
  });

  it('only members can create stop requests', async () => {
    await assertSucceeds(addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), stopRequest('student', 'emailOrg')));
    await assertFails(addDoc(collection(as('stranger'), 'orgs/emailOrg/stopRequests'), stopRequest('stranger', 'emailOrg')));
  });

  it("creates a stop request with exactly what the app writes", async () => {
    await assertSucceeds(addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), {
      ...stopRequest('student', 'emailOrg'),
      studentEmail: 'student@school.edu',
      childName: null,
      childGrade: null,
      stop: { id: 'stop1', name: 'Library', latitude: 38.6, longitude: -89.8 },
      driverUid: null,
      routeId: null,
      expiresAtMs: Date.now() + 15 * 60_000,
    }));
  });

  it("cannot backdate or future-date a stop request's createdAt", async () => {
    const create = (createdAt: unknown) =>
      addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), { ...stopRequest('student', 'emailOrg'), createdAt });
    await assertFails(create(Timestamp.fromMillis(Date.now() + 365 * 86_400_000)));
    await assertFails(create(Timestamp.fromMillis(Date.now() - 30 * 86_400_000)));
    const { createdAt: _omit, ...withoutCreatedAt } = stopRequest('student', 'emailOrg');
    await assertFails(addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), withoutCreatedAt));
  });

  it('cannot create a stop request that never expires', async () => {
    const create = (expiresAtMs: unknown) =>
      addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), { ...stopRequest('student', 'emailOrg'), expiresAtMs });
    await assertFails(create(9e15));
    await assertFails(create('never'));
    // A phone clock running an hour fast still works.
    await assertSucceeds(create(Date.now() + 75 * 60_000));
  });

  it('only members can write their public profile', async () => {
    await assertSucceeds(setDoc(doc(as('student'), 'orgs/emailOrg/publicUsers/student'), { displayName: 'Sam' }));
    await assertFails(setDoc(doc(as('stranger'), 'orgs/emailOrg/publicUsers/stranger'), { displayName: 'Mallory' }));
  });

  it('a driver can claim a pending request', async () => {
    await assertSucceeds(updateDoc(doc(as('driver'), 'orgs/emailOrg/stopRequests/req1'), {
      driverUid: 'driver', status: 'accepted',
    }));
  });

  it('admins can read every member; students cannot', async () => {
    await assertSucceeds(getDoc(doc(as('admin'), 'orgs/emailOrg/users/student')));
    await assertFails(getDoc(doc(as('student'), 'orgs/emailOrg/users/admin')));
  });
});

describe('email verification', () => {
  const unverified = (uid: string, provider: 'password' | 'google.com' | 'apple.com' | 'phone' = 'password') =>
    as(uid, provider, { emailVerified: false });

  it('an unverified email/password member sees no org, buses, names or requests', async () => {
    const db = unverified('student');
    await assertFails(getDoc(doc(db, 'orgs/emailOrg')));
    await assertFails(getDoc(doc(db, 'orgs/emailOrg/buses/driver')));
    await assertFails(getDoc(doc(db, 'orgs/emailOrg/publicUsers/driver')));
    await assertFails(addDoc(collection(db, 'orgs/emailOrg/stopRequests'), stopRequest('student', 'emailOrg')));
    await assertFails(setDoc(doc(db, 'orgs/emailOrg/publicUsers/student'), { displayName: 'Sam' }));
  });

  it('an unverified driver or admin gets no driver or admin powers', async () => {
    await assertFails(setDoc(doc(unverified('driver'), 'orgs/emailOrg/buses/driver'), { lat: 1, lng: 1 }));
    await assertFails(updateDoc(doc(unverified('driver'), 'orgs/emailOrg/stopRequests/req1'), {
      driverUid: 'driver', status: 'accepted',
    }));
    await assertFails(getDoc(doc(unverified('admin'), 'orgs/emailOrg/users/student')));
    await assertFails(updateDoc(doc(unverified('admin'), 'orgs/emailOrg'), { name: 'Renamed' }));
  });

  it('an unverified member can still read their own doc, so the app can show the verify screen', async () => {
    await assertSucceeds(getDoc(doc(unverified('student'), 'orgs/emailOrg/users/student')));
  });

  it('a verified email/password member keeps working', async () => {
    await assertSucceeds(getDoc(doc(as('student', 'password', { emailVerified: true }), 'orgs/emailOrg')));
  });

  it('Google, Apple and phone sessions are not affected', async () => {
    await assertSucceeds(getDoc(doc(unverified('student', 'google.com'), 'orgs/emailOrg')));
    await assertSucceeds(getDoc(doc(unverified('student', 'apple.com'), 'orgs/emailOrg')));
    await assertSucceeds(getDoc(doc(unverified('parentA', 'phone'), 'orgs/k12Org')));
  });
});

describe('SSO org', () => {
  it('SSO sessions work as usual', async () => {
    const db = as('ssoStudent', 'custom');
    await assertSucceeds(getDoc(doc(db, 'orgs/ssoOrg')));
    await assertSucceeds(getDoc(doc(db, 'orgs/ssoOrg/users/ssoStudent')));
    await assertSucceeds(addDoc(collection(db, 'orgs/ssoOrg/stopRequests'), stopRequest('ssoStudent', 'ssoOrg')));
    await assertSucceeds(getDoc(doc(as('ssoAdmin', 'custom'), 'orgs/ssoOrg/users/ssoStudent')));
  });

  it('a password session gets nothing, not even as an admin', async () => {
    const db = as('legacyAdmin', 'password');
    await assertFails(getDoc(doc(db, 'orgs/ssoOrg')));
    await assertFails(getDoc(doc(db, 'orgs/ssoOrg/users/legacyAdmin')));
    await assertFails(getDoc(doc(db, 'orgs/ssoOrg/users/ssoStudent')));
    await assertFails(updateDoc(doc(db, 'orgs/ssoOrg/users/legacyAdmin'), { displayName: 'x' }));
    await assertFails(updateDoc(doc(db, 'orgs/ssoOrg'), { name: 'Hijacked' }));
  });

  it('Google, Apple and phone sessions get nothing either', async () => {
    for (const provider of ['google.com', 'apple.com', 'phone'] as const) {
      const db = as('ssoStudent', provider);
      await assertFails(getDoc(doc(db, 'orgs/ssoOrg')));
      await assertFails(addDoc(collection(db, 'orgs/ssoOrg/stopRequests'), stopRequest('ssoStudent', 'ssoOrg')));
    }
  });
});

describe('plan limits on stops and routes', () => {
  const stops = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `Stop ${i}`, latitude: 38.6, longitude: -89.8 }));
  const routes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, name: `Route ${i}`, stopIds: [] }));

  async function setOrg(fields: Record<string, unknown>) {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'orgs/emailOrg'), fields, { merge: true }));
  }

  it('caps a trial org at 10 stops and 1 route', async () => {
    await setOrg({ subscriptionPlan: 'starter', subscriptionStatus: 'trialing' });
    const ref = doc(as('admin'), 'orgs/emailOrg');
    await assertSucceeds(updateDoc(ref, { stops: stops(10), routes: routes(1) }));
    await assertFails(updateDoc(ref, { stops: stops(11) }));
    await assertFails(updateDoc(ref, { routes: routes(2) }));
  });

  it('lets a Campus org go past the Starter caps', async () => {
    await setOrg({ subscriptionPlan: 'campus', subscriptionStatus: 'active' });
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg'), { stops: stops(40), routes: routes(5) }));
  });

  it('applies an Enterprise limit override on a paid plan', async () => {
    await setOrg({ subscriptionPlan: 'enterprise', subscriptionStatus: 'active', limitOverrides: { maxRoutes: 3 } });
    const ref = doc(as('admin'), 'orgs/emailOrg');
    await assertSucceeds(updateDoc(ref, { routes: routes(3) }));
    await assertFails(updateDoc(ref, { routes: routes(4) }));
  });

  it('lets a downgraded org shrink or edit an over-limit list, but not grow it', async () => {
    await setOrg({ subscriptionPlan: 'starter', subscriptionStatus: 'active', stops: stops(12) });
    const ref = doc(as('admin'), 'orgs/emailOrg');
    await assertSucceeds(updateDoc(ref, { stops: stops(11) }));
    await assertFails(updateDoc(ref, { stops: stops(12) }));
    await assertSucceeds(updateDoc(ref, { name: 'Renamed Org' }));
  });
});

describe('driver route lock', () => {
  const routes = [{ id: 'north', name: 'North', stopIds: [] }, { id: 'south', name: 'South', stopIds: [] }];
  async function setup(org: Record<string, unknown>, driverFields: Record<string, unknown> = {}) {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'orgs/emailOrg'), org, { merge: true });
      await setDoc(doc(db, 'orgs/emailOrg/users/driver'), driverFields, { merge: true });
      await setDoc(doc(db, 'orgs/emailOrg/buses/driver'), { online: false, routeId: null });
    });
  }
  const setRoute = (uid: string, routeId: string | null) =>
    setDoc(doc(as(uid), `orgs/emailOrg/buses/${uid}`), { routeId }, { merge: true });

  it('lets drivers pick any route when choosing is allowed (the default)', async () => {
    await setup({ routes });
    await assertSucceeds(setRoute('driver', 'south'));
  });

  it('keeps a driver on their assigned route when choosing is off', async () => {
    await setup({ routes, driversChooseRoute: false }, { defaultRouteId: 'north' });
    await assertSucceeds(setRoute('driver', 'north'));
    await assertFails(setRoute('driver', 'south'));
  });

  it('a driver cannot reassign their own route; an admin can, including their own', async () => {
    await setup({ routes, driversChooseRoute: false }, { defaultRouteId: 'north' });
    const driverRef = doc(as('driver'), 'orgs/emailOrg/users/driver');
    await assertFails(updateDoc(driverRef, { defaultRouteId: 'south' }));
    await assertFails(updateDoc(driverRef, { defaultRouteId: null }));
    await assertFails(updateDoc(driverRef, { displayName: 'Dee', defaultRouteId: 'south' }));
    await assertFails(setRoute('driver', 'south'));
    // Other profile edits still work, and an unchanged route doesn't count.
    await assertSucceeds(updateDoc(driverRef, { displayName: 'Dee', defaultRouteId: 'north' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg/users/driver'), { defaultRouteId: 'south' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg/users/admin'), { defaultRouteId: 'north' }));
  });

  it('blocks a driver with no assigned route from picking one, but allows clearing it', async () => {
    await setup({ routes, driversChooseRoute: false });
    await assertFails(setRoute('driver', 'north'));
    await assertSucceeds(setRoute('driver', null));
  });

  it("allows the org's only route without an assignment", async () => {
    await setup({ routes: [routes[0]], driversChooseRoute: false });
    await assertSucceeds(setRoute('driver', 'north'));
  });

  it('still allows GPS updates that leave the route unchanged', async () => {
    await setup({ routes, driversChooseRoute: false }, { defaultRouteId: 'north' });
    await env.withSecurityRulesDisabled((ctx) =>
      setDoc(doc(ctx.firestore(), 'orgs/emailOrg/buses/driver'), { routeId: 'south' }, { merge: true }));
    await assertSucceeds(setDoc(doc(as('driver'), 'orgs/emailOrg/buses/driver'), { latitude: 38.6, longitude: -89.8 }, { merge: true }));
  });

  it('lets admins choose any route', async () => {
    await setup({ routes, driversChooseRoute: false });
    await assertSucceeds(setRoute('admin', 'south'));
  });
});

describe('trial expiry', () => {
  const DAY = 86_400_000;
  async function setOrg(fields: Record<string, unknown>) {
    await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'orgs/emailOrg'), fields, { merge: true }));
  }
  const goOnline = () => setDoc(doc(as('driver'), 'orgs/emailOrg/buses/driver'), { online: true });
  const requestStop = () => addDoc(collection(as('student'), 'orgs/emailOrg/stopRequests'), stopRequest('student', 'emailOrg'));

  it('keeps an org running while its trial is still on', async () => {
    await setOrg({ subscriptionStatus: 'trialing', trialEndsAt: Timestamp.fromMillis(Date.now() + 3 * DAY) });
    await assertSucceeds(goOnline());
    await assertSucceeds(requestStop());
  });

  it('stops buses and stop requests once the trial has ended', async () => {
    await setOrg({ subscriptionStatus: 'trialing', trialEndsAt: Timestamp.fromMillis(Date.now() - DAY) });
    await assertFails(goOnline());
    await assertFails(requestStop());
  });

  it('never expires a trial with no end date', async () => {
    await setOrg({ subscriptionStatus: 'trialing' });
    await assertSucceeds(goOnline());
  });

  it('ignores a stale trial end date once the org subscribes', async () => {
    await setOrg({ subscriptionStatus: 'active', trialEndsAt: Timestamp.fromMillis(Date.now() - 30 * DAY) });
    await assertSucceeds(goOnline());
    await assertSucceeds(requestStop());
  });
});

describe('org type', () => {
  it('lets an admin set a known org type', async () => {
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg'), { orgType: 'university' }));
    await assertSucceeds(updateDoc(doc(as('admin'), 'orgs/emailOrg'), { orgType: 'k12' }));
  });

  it('rejects an unknown org type', async () => {
    await assertFails(updateDoc(doc(as('admin'), 'orgs/emailOrg'), { orgType: 'casino' }));
  });

  it('does not let non-admins change the org type', async () => {
    await assertFails(updateDoc(doc(as('driver'), 'orgs/emailOrg'), { orgType: 'k12' }));
    await assertFails(updateDoc(doc(as('student'), 'orgs/emailOrg'), { orgType: 'k12' }));
  });
});

describe('K-12 approval', () => {
  const parent = (uid: string) => as(uid, 'phone');

  it('a pending or declined member sees no buses, org, names or stop requests', async () => {
    for (const uid of ['pendingParent', 'declinedParent']) {
      await assertFails(getDoc(doc(parent(uid), 'orgs/k12Org')));
      await assertFails(getDoc(doc(parent(uid), 'orgs/k12Org/buses/k12Driver')));
      await assertFails(getDoc(doc(parent(uid), 'orgs/k12Org/publicUsers/parentA')));
      await assertFails(addDoc(collection(parent(uid), 'orgs/k12Org/stopRequests'), stopRequest(uid, 'k12Org')));
      await assertFails(addDoc(collection(parent(uid), `orgs/k12Org/users/${uid}/children`), { name: 'Kid' }));
    }
  });

  it('a pending member can read their own doc and save a push token, to hear when approved', async () => {
    const ref = doc(parent('pendingParent'), 'orgs/k12Org/users/pendingParent');
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(updateDoc(ref, { expoPushToken: 'ExponentPushToken[x]' }));
  });

  it('a pending or declined member cannot approve themselves or rewrite their request', async () => {
    const ref = doc(parent('pendingParent'), 'orgs/k12Org/users/pendingParent');
    await assertFails(updateDoc(ref, { approvalStatus: 'approved' }));
    await assertFails(updateDoc(ref, { approvalRequest: { children: [] } }));
    await assertFails(updateDoc(ref, { relationship: 'guardian' }));
    await assertFails(updateDoc(doc(parent('declinedParent'), 'orgs/k12Org/users/declinedParent'), {
      approvalStatus: 'pending',
    }));
  });

  it('a pending or declined member cannot change the phone or name the admin checks', async () => {
    for (const uid of ['pendingParent', 'declinedParent']) {
      const ref = doc(parent(uid), `orgs/k12Org/users/${uid}`);
      await assertFails(updateDoc(ref, { phone: '+15555550199' }));
      await assertFails(updateDoc(ref, { phoneVerified: true }));
      await assertFails(updateDoc(ref, { displayName: 'Someone Else' }));
      await assertFails(updateDoc(ref, { expoPushToken: 'ExponentPushToken[x]', phone: '+15555550199' }));
    }
    await assertSucceeds(updateDoc(doc(parent('pendingParent'), 'orgs/k12Org/users/pendingParent'), {
      lastLoginAt: Timestamp.now(),
    }));
  });

  it('an approved member can still edit their own phone and name', async () => {
    const ref = doc(parent('parentA'), 'orgs/k12Org/users/parentA');
    await assertSucceeds(updateDoc(ref, { phone: '+15555550123', phoneVerified: false, displayName: 'Parent A' }));
  });

  it('an admin cannot approve from the client either — only the backend can', async () => {
    await assertFails(updateDoc(doc(as('k12Admin'), 'orgs/k12Org/users/pendingParent'), { approvalStatus: 'approved' }));
  });

  it("an admin can read a parent's children (incl. ones added after approval); other parents cannot", async () => {
    await assertSucceeds(getDoc(doc(as('k12Admin'), 'orgs/k12Org/users/parentA/children/kidA')));
    await assertFails(getDoc(doc(as('k12Driver'), 'orgs/k12Org/users/parentA/children/kidA')));
  });

  it('members without an approvalStatus (joined before approvals) keep working', async () => {
    await assertSucceeds(getDoc(doc(parent('parentA'), 'orgs/k12Org')));
    await assertSucceeds(getDoc(doc(parent('parentA'), 'orgs/k12Org/buses/k12Driver')));
  });
});

// Payloads mirror what DriverScreen and LocationContext write; keep in sync.
describe("driver's side of a stop request", () => {
  const req1 = (uid = 'driver') => doc(as(uid), 'orgs/emailOrg/stopRequests/req1');
  const setStatus = async (status: string, extra: Record<string, unknown> = {}) => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'orgs/emailOrg/stopRequests/req1'), { status, ...extra });
    });
  };

  it('stamps the approach and arrival heads-ups', async () => {
    await assertSucceeds(updateDoc(req1(), { approachingAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(req1(), { arrivedAt: serverTimestamp() }));
  });

  it('asks the rider to confirm a drive-by or a logged boarding', async () => {
    await assertSucceeds(updateDoc(req1(), {
      status: 'awaiting_confirmation',
      confirmationExpiresAtMs: Date.now() + 5 * 60 * 1000,
      completedReason: 'proximity_drive_by',
      driverUid: 'driver',
    }));
    await setStatus('accepted');
    await assertSucceeds(updateDoc(req1(), {
      status: 'awaiting_confirmation',
      confirmationExpiresAtMs: Date.now() + 5 * 60 * 1000,
      completedReason: 'driver_boarding_save',
      driverUid: 'driver',
    }));
  });

  it("can list only the open requests it holds, as Go Offline and Start Break do", async () => {
    const reqCol = collection(as('driver'), 'orgs/emailOrg/stopRequests');
    const isOpen = where('status', 'in', ['pending', 'accepted']);
    await assertSucceeds(getDocs(query(reqCol, where('driverUid', '==', 'driver'), isOpen)));
    await assertSucceeds(getDocs(query(reqCol, where('driverId', '==', 'driver'), isOpen)));
    // A rider can't run the driver's query.
    await assertFails(getDocs(query(collection(as('student'), 'orgs/emailOrg/stopRequests'), where('driverUid', '==', 'driver'), isOpen)));
  });

  it('cancels as "No one here", skipped or offline', async () => {
    await assertSucceeds(updateDoc(req1(), {
      status: 'cancelled', cancelledReason: 'driver_no_show', cancelledAt: serverTimestamp(),
    }));
    await setStatus('pending');
    await assertSucceeds(updateDoc(req1(), {
      status: 'cancelled', cancelledReason: 'driver_skipped', cancelledAt: serverTimestamp(),
    }));
    await setStatus('pending');
    // LocationContext cancels with a merged set when the driver goes offline.
    await assertSucceeds(setDoc(req1(), {
      status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'driver_offline',
    }, { merge: true }));
  });

  it("cannot rewrite the rider, stop, org, expiry or creation time", async () => {
    await assertFails(updateDoc(req1(), { status: 'accepted', studentUid: 'admin' }));
    await assertFails(updateDoc(req1(), { status: 'accepted', stopId: 'elsewhere' }));
    await assertFails(updateDoc(req1(), { status: 'accepted', orgId: 'ssoOrg' }));
    await assertFails(updateDoc(req1(), { status: 'accepted', expiresAtMs: 9e15 }));
    await assertFails(updateDoc(req1(), { arrivedAt: serverTimestamp(), createdAt: serverTimestamp() }));
  });

  it('cannot change a request once it is no longer active', async () => {
    await setStatus('cancelled', { cancelledReason: 'driver_no_show' });
    await assertFails(updateDoc(req1(), { status: 'pending' }));
    await assertFails(updateDoc(req1(), { cancelledReason: 'student_cancelled' }));

    await setStatus('completed', { completedReason: 'rider_confirmed' });
    await assertFails(updateDoc(req1(), { completedReason: 'proximity_drive_by' }));

    // While the rider is being asked, only the rider can answer.
    await setStatus('awaiting_confirmation', { completedReason: 'proximity_drive_by' });
    await assertFails(updateDoc(req1(), {
      status: 'completed', completedAt: serverTimestamp(), completedReason: 'proximity_drive_by',
    }));
  });

  it("a rider or another org's driver cannot do the driver's part", async () => {
    await assertFails(updateDoc(req1('student'), {
      status: 'cancelled', cancelledReason: 'driver_no_show', cancelledAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(req1('student'), {
      status: 'completed', completedAt: serverTimestamp(), completedReason: 'proximity_drive_by',
    }));
    await assertFails(updateDoc(req1('student'), { arrivedAt: serverTimestamp() }));
    await assertFails(updateDoc(req1('k12Driver'), {
      status: 'cancelled', cancelledReason: 'driver_no_show', cancelledAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(req1('stranger'), { arrivedAt: serverTimestamp() }));
  });
});

describe("rider's own stop request", () => {
  const req1 = () => doc(as('student'), 'orgs/emailOrg/stopRequests/req1');
  const awaiting = async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), 'orgs/emailOrg/stopRequests/req1'), {
        status: 'awaiting_confirmation', driverUid: 'driver', confirmationExpiresAtMs: Date.now() + 300_000,
      });
    });
  };

  it('cancels with exactly what the app writes', async () => {
    await assertSucceeds(updateDoc(req1(), {
      status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'student_cancelled',
    }));
  });

  it('can still cancel the way older app builds do (status only)', async () => {
    await assertSucceeds(updateDoc(req1(), { status: 'cancelled' }));
  });

  it('times out with the expiry reason', async () => {
    await assertSucceeds(updateDoc(req1(), {
      status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'ttl_expired_15m',
    }));
  });

  it("cannot blame the driver in the request's cancel reason", async () => {
    await assertFails(updateDoc(req1(), { status: 'cancelled', cancelledReason: 'driver_skipped' }));
    await assertFails(updateDoc(req1(), { status: 'cancelled', cancelledReason: 'driver_offline' }));
  });

  it('cannot hand the request to another member or rewrite it while cancelling', async () => {
    await assertFails(updateDoc(req1(), { status: 'cancelled', studentUid: 'driver' }));
    await assertFails(updateDoc(req1(), { status: 'cancelled', stopId: 'elsewhere' }));
    await assertFails(updateDoc(req1(), { status: 'cancelled', driverUid: 'driver' }));
  });

  it('confirms or lets the confirmation lapse, but rewrites nothing else', async () => {
    await awaiting();
    await assertFails(updateDoc(req1(), { status: 'completed', studentUid: 'driver' }));
    await assertSucceeds(updateDoc(req1(), {
      status: 'completed', completedAt: serverTimestamp(), completedReason: 'rider_confirmed',
    }));
  });

  it('says "not yet" without resetting the expiry or reassigning the request', async () => {
    await awaiting();
    await assertFails(updateDoc(req1(), { status: 'pending', confirmationExpiresAtMs: null, studentUid: 'admin' }));
    await assertFails(updateDoc(req1(), { status: 'pending', confirmationExpiresAtMs: null, expiresAtMs: 9e15 }));
    await assertSucceeds(updateDoc(req1(), { status: 'pending', confirmationExpiresAtMs: null }));
  });

  describe('after the bus came by (arrival stamps set)', () => {
    const awaitingAfterVisit = async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await updateDoc(doc(ctx.firestore(), 'orgs/emailOrg/stopRequests/req1'), {
          status: 'awaiting_confirmation', driverUid: 'driver', confirmationExpiresAtMs: Date.now() + 300_000,
          completedReason: 'proximity_drive_by',
          arrivedAt: Timestamp.fromMillis(Date.now() - 60_000),
          approachingAt: Timestamp.fromMillis(Date.now() - 120_000),
        });
      });
    };

    it('says "not yet" and clears the stamps so the next bus is announced', async () => {
      await awaitingAfterVisit();
      await assertSucceeds(updateDoc(req1(), {
        status: 'pending', confirmationExpiresAtMs: null, arrivedAt: null, approachingAt: null,
      }));
    });

    it('still says "not yet" the way older app builds do (stamps untouched)', async () => {
      await awaitingAfterVisit();
      await assertSucceeds(updateDoc(req1(), { status: 'pending', confirmationExpiresAtMs: null }));
    });

    it('cannot set or move the arrival stamps', async () => {
      await awaitingAfterVisit();
      await assertFails(updateDoc(req1(), {
        status: 'pending', confirmationExpiresAtMs: null, arrivedAt: serverTimestamp(),
      }));
      await assertFails(updateDoc(req1(), {
        status: 'pending', confirmationExpiresAtMs: null, approachingAt: Timestamp.fromMillis(0),
      }));
    });
  });
});
