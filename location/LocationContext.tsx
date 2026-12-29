// location/LocationContext.tsx
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import {
  addDoc,
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  increment,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db, auth } from '../firebase/firebaseconfig';
import { useOrg } from '../src/org/OrgContext';
import { useAuth } from '../src/auth/AuthProvider';
import { isRouteActive } from '../src/utils/scheduleUtils';
import { busReconcileKey, isAbandonedOnlineBus } from '../src/utils/busReconcile';
import { routeHasServingBus } from '../src/utils/routeDisplay';
import { notifyStudentRequestCancelled } from '../src/utils/pushNotifications';
import { showAlert } from '../src/utils/alerts';
import { ONLINE_BUS_STALE_SECONDS } from '../src/constants/stops';
import { shouldSendHeartbeat, shouldWriteBusPosition } from '../src/utils/busMotion';
import { shiftLeftItsOrg } from '../src/utils/shiftOrg';
import { shouldStopForInactivity } from '../src/utils/shiftInactivity';

type LocationContextType = {
  isSharing: boolean;
  startSharing: (routeId?: string) => Promise<void>;
  /** The driver switched routes mid-shift: service-hours checks follow the new route. */
  setSharingRouteId: (routeId: string | null) => void;
  stopSharing: () => Promise<void>;
  isOnBreak: boolean;
  breakEndsAt: Date | null;
  breaksTakenThisShift: number;
  startBreak: (minutes: number) => Promise<void>;
  endBreak: () => Promise<void>;
};

const LocationContext = createContext<LocationContextType>({
  isSharing: false,
  startSharing: async () => {},
  setSharingRouteId: () => {},
  stopSharing: async () => {},
  isOnBreak: false,
  breakEndsAt: null,
  breaksTakenThisShift: 0,
  startBreak: async () => {},
  endBreak: async () => {},
});

// How often to check whether a heartbeat write is due (see shouldSendHeartbeat).
const HEARTBEAT_CHECK_MS = 5 * 1000;
const INACTIVITY_CHECK_MS = 60 * 1000; // check for the inactivity auto-stop once per minute
const KEEP_AWAKE_TAG = 'driver-shift';

// Ignore GPS readings with accuracy worse than this (meters)
const GPS_ACCURACY_MAX_M = 80;
// EMA smoothing factor (0 = max smooth/lag, 1 = no smoothing)
const EMA_ALPHA = 0.4;


function getTimestampMs(data: any): number | null {
  const updatedAtMs = typeof data?.updatedAt?.toMillis === 'function' ? data.updatedAt.toMillis() : null;
  if (updatedAtMs !== null && !Number.isNaN(updatedAtMs)) return updatedAtMs;

  const lastSeenMs = typeof data?.lastSeen?.toMillis === 'function' ? data.lastSeen.toMillis() : null;
  if (lastSeenMs !== null && !Number.isNaN(lastSeenMs)) return lastSeenMs;

  const updatedAtDateMs = typeof data?.updatedAt === 'string' ? new Date(data.updatedAt).getTime() : null;
  if (updatedAtDateMs !== null && !Number.isNaN(updatedAtDateMs)) return updatedAtDateMs;

  const lastSeenDateMs = typeof data?.lastSeen === 'string' ? new Date(data.lastSeen).getTime() : null;
  if (lastSeenDateMs !== null && !Number.isNaN(lastSeenDateMs)) return lastSeenDateMs;

  return null;
}

function todayDateString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function requireUid(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error('Not authenticated (uid missing)');
  return uid;
}

async function assertDriverRole(uid: string, orgId: string) {
  if (!orgId) throw new Error(`Cannot verify driver role for uid ${uid}: orgId is empty.`);
  try {
    const path = doc(db, 'orgs', orgId, 'users', uid);
    const snap = await getDoc(path);

    if (!snap.exists()) {
      throw new Error(`Missing user doc for uid ${uid} in org ${orgId}.`);
    }

    const role = (snap.data() as any)?.role ?? null;
    if (role !== 'driver' && role !== 'admin') {
      throw new Error(
        `Not allowed: user ${uid} role is "${role}". Expected "driver" or "admin".`,
      );
    }
  } catch (e: any) {
    throw new Error(`Cannot verify driver role for uid ${uid}. ${e?.message ?? e}`);
  }
}

async function cancelActiveStopRequestsForDriver(uid: string, orgId: string) {
  if (!orgId) return;
  const reqCol = collection(db, 'orgs', orgId, 'stopRequests');
  // Only open requests: without the status filter this read every request
  // the driver ever handled (each one a billed read) on every Go Offline.
  const isOpen = where('status', 'in', ['pending', 'accepted']);
  const byDriverUid = await getDocs(query(reqCol, where('driverUid', '==', uid), isOpen));
  const byDriverId = await getDocs(query(reqCol, where('driverId', '==', uid), isOpen));

  const merged = [...byDriverUid.docs, ...byDriverId.docs];
  const seen = new Set<string>();

  const active = merged.filter((snap) => {
    if (seen.has(snap.id)) return false;
    seen.add(snap.id);
    const status = (snap.data() as any)?.status;
    return status === 'pending' || status === 'accepted';
  });

  if (active.length === 0) return;

  const batch = writeBatch(db);
  active.forEach((snap) => {
    batch.set(snap.ref, { status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'driver_offline' }, { merge: true });
  });

  await batch.commit();

  // Fire-and-forget: notify each affected student
  active.forEach((snap) => {
    const studentUid = (snap.data() as any)?.studentUid as string | undefined;
    if (studentUid) {
      void notifyStudentRequestCancelled(orgId, studentUid, 'driver_offline');
    }
  });
}


async function cancelPendingStopRequestsIfNoBusesOnline(excludedUid: string, orgId: string) {
  if (!orgId) return;
  const busCol = collection(db, 'orgs', orgId, 'buses');
  const reqCol = collection(db, 'orgs', orgId, 'stopRequests');

  const busesSnap = await getDocs(busCol);

  // Other buses still online, and the route each is driving.
  const otherOnline: string[] = [];
  const otherRouteIds: Record<string, string | null> = {};
  busesSnap.docs.forEach((snap) => {
    if (snap.id === excludedUid) return;
    const data: any = snap.data();
    if (data?.online !== true) return;
    const tsMs = getTimestampMs(data);
    if (tsMs === null || Date.now() - tsMs > ONLINE_BUS_STALE_SECONDS * 1000) return;
    otherOnline.push(snap.id);
    otherRouteIds[snap.id] = typeof data.routeId === 'string' ? data.routeId : null;
  });

  const allPending = await getDocs(query(reqCol, where('status', 'in', ['pending', 'accepted'])));
  // Cancel only requests no remaining bus can serve: with routes, a request
  // on a route that still has a bus stays; when the last bus on a route goes
  // offline its riders are told instead of waiting for a bus that won't come.
  const toCancel = allPending.docs.filter((snap) => {
    const routeId = (snap.data() as any)?.routeId ?? null;
    return !routeHasServingBus(routeId, otherOnline, otherRouteIds);
  });
  if (toCancel.length === 0) return;

  const batch = writeBatch(db);
  toCancel.forEach((snap) => {
    batch.set(snap.ref, { driverUid: excludedUid, status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'no_buses_online' }, { merge: true });
  });

  await batch.commit();

  // Fire-and-forget: notify each affected student
  toCancel.forEach((snap) => {
    const studentUid = (snap.data() as any)?.studentUid as string | undefined;
    if (studentUid) {
      void notifyStudentRequestCancelled(orgId, studentUid, 'no_buses_online');
    }
  });
}

export const LocationProvider = ({ children }: { children: React.ReactNode }) => {
  const { org } = useOrg();
  const { role, user } = useAuth();
  const orgId = org?.orgId ?? '';
  const [isSharing, setIsSharing] = useState(false);

  const watchSub = useRef<Location.LocationSubscription | null>(null);
  // A ref, not state: isSharing/watchSub only flip after several awaits, so a
  // double tap could otherwise start two GPS watches (one orphaned forever)
  // and two driverSessions docs.
  const startingRef = useRef(false);
  const currentUid = useRef<string | null>(null);
  const currentRouteIdRef = useRef<string | null>(null);
  const sessionDocId = useRef<string | null>(null);
  const sessionStartMs = useRef<number>(0);
  const sessionOrgId = useRef<string>('');

  const lastWrittenAt = useRef<number>(0);
  const lastWrittenCoords = useRef<{ latitude: number; longitude: number } | null>(null);
  const smoothedCoords = useRef<{ latitude: number; longitude: number } | null>(null);
  const lastActivityAt = useRef<number>(Date.now());

  const [isOnBreak, setIsOnBreak] = useState(false);
  const [breakEndsAt, setBreakEndsAt] = useState<Date | null>(null);
  const [breaksTakenThisShift, setBreaksTakenThisShift] = useState(0);
  const breakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPausedRef = useRef(false);
  // "Your Bus Is Paused" reminder fires at most once per shift — one per
  // backgrounding is noise for a driver who checks their phone often.
  const notifiedPausedRef = useRef(false);
  // Keep a stable ref to org.routes so the inactivity-check effect doesn't restart
  // its interval on every org snapshot (org?.routes is a new array reference each time).
  const orgRoutesRef = useRef(org?.routes ?? []);
  orgRoutesRef.current = org?.routes ?? [];
  // Same for the timezone, so a mid-shift timezone change is honored by the
  // schedule auto-stop instead of the value captured when sharing started.
  const orgTimezoneRef = useRef(org?.timezone);
  orgTimezoneRef.current = org?.timezone;

  const notifyPaused = () => {
    Notifications.scheduleNotificationAsync({
      content: {
        title: 'Your Bus Is Paused',
        body: 'Riders stop seeing your bus while Shuttler is closed or your phone is locked. Reopen Shuttler to keep sharing, or to end your shift.',
      },
      trigger: null,
    });
  };

  const writeBusDoc = async (
    uid: string,
    coords: { latitude: number; longitude: number },
    isSessionStart = false,
  ) => {
    if (!orgId) return;
    if (isPausedRef.current) return;
    const busRef = doc(db, 'orgs', orgId, 'buses', uid);
    await setDoc(
      busRef,
      {
        driverUid: uid,
        latitude: coords.latitude,
        longitude: coords.longitude,
        online: true,
        onBreak: false,
        lastSeen: serverTimestamp(),
        updatedAt: serverTimestamp(),
        // Each shift starts with seats available; the driver updates it as the bus fills.
        ...(isSessionStart && { sessionStartAt: serverTimestamp(), occupancy: 'open' }),
      },
      { merge: true },
    );
  };

  const markOffline = async (uid: string, targetOrgId: string = orgId) => {
    if (!targetOrgId) return;
    // Doc delete is forbidden by rules; set online=false and clear the last
    // known position instead — otherwise it stays readable by every org
    // member (admins, other drivers) indefinitely after the shift ends.
    const busRef = doc(db, 'orgs', targetOrgId, 'buses', uid);
    await setDoc(
      busRef,
      {
        online: false,
        latitude: deleteField(),
        longitude: deleteField(),
        lastSeen: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
  };

  // ✅ Startup reconciliation:
  // If Firestore still says online=true but lastSeen/updatedAt is stale (the
  // app was closed mid-shift), force online=false and clear the position.
  // Runs once per signed-in driver and org, not once per mount: this provider
  // mounts at app launch, before the auth session is restored and the org is
  // loaded, so a mount-only run always returned early. See busReconcile.ts.
  const reconcileKey = busReconcileKey(user?.uid, orgId, role);
  const reconciledKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!reconcileKey || reconciledKeyRef.current === reconcileKey) return;
    reconciledKeyRef.current = reconcileKey;
    const uid = user?.uid;
    if (!uid) return;

    (async () => {
      try {
        const busRef = doc(db, 'orgs', orgId, 'buses', uid);
        const snap = await getDoc(busRef);
        if (!snap.exists()) return;
        if (!isAbandonedOnlineBus(snap.data(), Date.now())) return;
        // A shift started while we were reading owns the bus doc now.
        if (currentUid.current || startingRef.current) return;
        await markOffline(uid);
      } catch (err) {
        // best-effort only
        console.warn('LocationProvider startup reconcile skipped:', err);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reconcileKey]);

  // Stop sharing immediately if an admin demotes the driver to a non-driver role
  // while they are actively broadcasting. Without this, the bus doc stays online
  // and the location continues to be broadcast indefinitely after the role change.
  useEffect(() => {
    if (!isSharing) return;
    if (role === 'driver' || role === 'admin') return;
    // Role dropped below driver level while sharing — stop immediately.
    stopSharing().catch((err) => console.error('Role-change auto-stop failed:', err));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, isSharing]);

  // End the shift if the selected org changes under it ("Switch Organization",
  // org or account deleted). The GPS callback keeps the org it started with,
  // and the orgId claim keeps the driver role, so without this the driver
  // would go on broadcasting to the old org from the org picker, with no Stop
  // button on screen. stopSharing() ends it in the shift's own org.
  useEffect(() => {
    if (!isSharing) return;
    if (!shiftLeftItsOrg(sessionOrgId.current, orgId)) return;
    stopSharing().catch((err) => console.error('Org-change auto-stop failed:', err));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, isSharing]);

  // Keep the screen on for the whole shift. watchPositionAsync only delivers
  // fixes while the app is in the foreground (iOS and Android), so when the
  // phone auto-locks, the bus stops updating and drops off the rider map.
  useEffect(() => {
    if (!isSharing) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch((err) => console.warn('Keep awake failed:', err));
    return () => {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [isSharing]);

  // ✅ AppState reminder only: do NOT force driver offline when app backgrounds.
  // Drivers should only go offline when they explicitly stop sharing, or after stale startup reconciliation.
  useEffect(() => {
    const onChange = (state: string) => {
      if (state === 'active' || state === 'inactive') return;
      if (!isSharing) return;
      if (notifiedPausedRef.current) return;

      // Warn, but preserve sharing state. Once per shift is enough.
      notifiedPausedRef.current = true;
      notifyPaused();
    };

    const sub = AppState.addEventListener('change', onChange);

    return () => {
      sub.remove();

      // Provider unmount cleanup (best-effort)
      const uid = currentUid.current;
      if (uid && isSharing) {
        notifyPaused();
        markOffline(uid).catch(() => {});
      }
    };
  }, [isSharing]);

  const startSharing = async (routeId?: string) => {
    if (isSharing || watchSub.current || startingRef.current) return;
    startingRef.current = true;
    try {
      await beginSharing(routeId);
    } finally {
      startingRef.current = false;
    }
  };

  const setSharingRouteId = (routeId: string | null) => {
    currentRouteIdRef.current = routeId;
  };

  const beginSharing = async (routeId?: string) => {
    const uid = requireUid();
    currentUid.current = uid;
    currentRouteIdRef.current = routeId ?? null;

    // 🔒 Make missing/incorrect role obvious (instead of silent permission-denied)
    await assertDriverRole(uid, orgId);

    const fg = await Location.requestForegroundPermissionsAsync();
    if (fg.status !== 'granted') {
      currentUid.current = null;
      showAlert(
        'Shuttler needs location access to share your position with riders. Enable Location for Shuttler in your device Settings, then try again.',
        'Location Permission Denied',
      );
      return;
    }

    // Request background permission so watchPositionAsync keeps running when app is backgrounded.
    // This is best-effort - sharing still works foreground-only if denied.
    // iOS only: the Android build doesn't declare ACCESS_BACKGROUND_LOCATION.
    if (Platform.OS === 'ios') {
      await Location.requestBackgroundPermissionsAsync().catch(() => {});
    }

    // ✅ Single initial write attempt (no duplicates)
    try {
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      const coords = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };
      smoothedCoords.current = coords;
      await writeBusDoc(uid, coords, true);
      lastWrittenAt.current = Date.now();
      lastWrittenCoords.current = coords;
    } catch (err) {
      console.error('Error obtaining initial location:', {
        code: (err as any)?.code,
        message: (err as any)?.message,
        err,
        uid,
      });
      currentUid.current = null;
      showAlert(
        "Couldn't get a GPS fix to start your shift. Make sure Location Services are on and you have a clear view of the sky, then try again.",
        'Failed to Start Shift',
      );
      return; // don't start watch if we can't write
    }

    // Restore persisted break count for today (survives stop/start within the same day)
    try {
      const busSnap = await getDoc(doc(db, 'orgs', orgId, 'buses', uid));
      if (busSnap.exists()) {
        const d = busSnap.data() as any;
        const today = todayDateString();
        if (d?.breakShiftDate === today) {
          setBreaksTakenThisShift(d?.breaksTakenThisShift ?? 0);
        } else {
          setBreaksTakenThisShift(0);
          // Reset stale count in Firestore so it's clean for today
          await setDoc(doc(db, 'orgs', orgId, 'buses', uid), { breaksTakenThisShift: 0, breakShiftDate: today }, { merge: true });
        }
      }
    } catch {
      // non-critical
    }

    // Record session start
    try {
      sessionStartMs.current = Date.now();
      sessionOrgId.current = orgId;
      const ref = await addDoc(collection(db, 'orgs', orgId, 'driverSessions'), {
        driverUid: uid,
        routeId: routeId ?? null,
        startedAt: serverTimestamp(),
        endedAt: null,
        durationMs: null,
      });
      sessionDocId.current = ref.id;
    } catch {
      // non-critical — session tracking is best-effort
    }

    lastActivityAt.current = Date.now();
    notifiedPausedRef.current = false;

    watchSub.current = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.BestForNavigation,
        timeInterval: 1000,
        distanceInterval: 2,
      },
      async (loc) => {
        try {
          const id = currentUid.current;
          if (!id) return;

          // Any GPS reading counts as activity (even low-accuracy ones)
          lastActivityAt.current = Date.now();

          // Skip readings with poor GPS accuracy to reduce off-road drift
          const gpsAccuracy = loc.coords.accuracy;
          if (gpsAccuracy !== null && gpsAccuracy > GPS_ACCURACY_MAX_M) return;

          const raw = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };

          // Apply EMA smoothing to reduce jitter / off-road spikes
          const prev = smoothedCoords.current;
          const coords = prev
            ? {
                latitude: EMA_ALPHA * raw.latitude + (1 - EMA_ALPHA) * prev.latitude,
                longitude: EMA_ALPHA * raw.longitude + (1 - EMA_ALPHA) * prev.longitude,
              }
            : raw;
          smoothedCoords.current = coords;

          const now = Date.now();
          if (!shouldWriteBusPosition(now, lastWrittenAt.current)) return;

          // Claim the slot before awaiting: setDoc resolves only once the
          // server acks, and on a weak signal the next fixes (about one a
          // second) would otherwise each start another write.
          lastWrittenAt.current = now;
          lastWrittenCoords.current = coords;
          await writeBusDoc(id, coords);
        } catch (err) {
          console.error('Error sharing location:', {
            code: (err as any)?.code,
            message: (err as any)?.message,
            err,
          });
        }
      },
    );

    setIsSharing(true);
  };

  const stopSharing = async () => {
    const uid = currentUid.current;
    if (!uid) return;
    // Claim the stop up front: a concurrent call (a manual tap racing an
    // inactivity/schedule auto-stop) bails out instead of cancelling riders'
    // requests twice, and GPS callbacks during teardown stop writing.
    currentUid.current = null;
    // The org this shift started in: the selected org may already be another
    // one (or none) when this runs after "Switch Organization".
    const shiftOrgId = sessionOrgId.current || orgId;

    // Close session doc before anything else so the timestamp is accurate
    if (sessionDocId.current && sessionOrgId.current) {
      try {
        await updateDoc(
          doc(db, 'orgs', sessionOrgId.current, 'driverSessions', sessionDocId.current),
          {
            endedAt: serverTimestamp(),
            durationMs: Date.now() - sessionStartMs.current,
          },
        );
      } catch {
        // non-critical
      }
    }

    try {
      if (watchSub.current) {
        watchSub.current.remove();
        watchSub.current = null;
      }

      await markOffline(uid, shiftOrgId);
      await cancelActiveStopRequestsForDriver(uid, shiftOrgId);
      await cancelPendingStopRequestsIfNoBusesOnline(uid, shiftOrgId);
    } catch (err) {
      console.error('Error during stopSharing:', {
        code: (err as any)?.code,
        message: (err as any)?.message,
        err,
      });
    } finally {
      currentUid.current = null;
      sessionDocId.current = null;
      sessionStartMs.current = 0;
      sessionOrgId.current = '';
      lastWrittenAt.current = 0;
      lastWrittenCoords.current = null;
      smoothedCoords.current = null;
      // Clear any active break (keep breaksTakenThisShift — reloaded from Firestore on next startSharing)
      if (breakTimerRef.current) { clearTimeout(breakTimerRef.current); breakTimerRef.current = null; }
      isPausedRef.current = false;
      setIsOnBreak(false);
      setBreakEndsAt(null);
      setIsSharing(false);
    }
  };

  const startBreak = async (minutes: number) => {
    const uid = currentUid.current;
    if (!uid || !orgId || !isSharing) return;

    isPausedRef.current = true;
    const endsAt = new Date(Date.now() + minutes * 60 * 1000);
    setBreakEndsAt(endsAt);
    setIsOnBreak(true);
    setBreaksTakenThisShift((prev) => prev + 1);

    // Mark bus doc as on-break and persist the incremented count keyed to today
    try {
      const busRef = doc(db, 'orgs', orgId, 'buses', uid);
      await setDoc(busRef, {
        onBreak: true,
        breakEndsAt: endsAt,
        updatedAt: serverTimestamp(),
        breaksTakenThisShift: increment(1),
        breakShiftDate: todayDateString(),
      }, { merge: true });
    } catch (err) {
      console.error('startBreak: failed to update bus doc', err);
    }

    // Cancel pending requests with driver_on_break reason
    try {
      const reqCol = collection(db, 'orgs', orgId, 'stopRequests');
      // Only open requests, as in cancelActiveStopRequestsForDriver.
      const isOpen = where('status', 'in', ['pending', 'accepted']);
      const byDriverUid = await getDocs(query(reqCol, where('driverUid', '==', uid), isOpen));
      const byDriverId = await getDocs(query(reqCol, where('driverId', '==', uid), isOpen));
      const merged = [...byDriverUid.docs, ...byDriverId.docs];
      const seen = new Set<string>();
      const active = merged.filter((snap) => {
        if (seen.has(snap.id)) return false;
        seen.add(snap.id);
        const status = (snap.data() as any)?.status;
        return status === 'pending' || status === 'accepted';
      });
      if (active.length > 0) {
        const batch = writeBatch(db);
        active.forEach((snap) => {
          batch.set(snap.ref, { status: 'cancelled', cancelledAt: serverTimestamp(), cancelledReason: 'driver_on_break' }, { merge: true });
        });
        await batch.commit();
      }
    } catch (err) {
      console.error('startBreak: failed to cancel requests', err);
    }

    // Auto-end after the timer
    if (breakTimerRef.current) clearTimeout(breakTimerRef.current);
    breakTimerRef.current = setTimeout(() => {
      endBreak();
    }, minutes * 60 * 1000);
  };

  const endBreak = async () => {
    const uid = currentUid.current;
    if (breakTimerRef.current) { clearTimeout(breakTimerRef.current); breakTimerRef.current = null; }
    isPausedRef.current = false;
    // The break wasn't inactivity: give the driver the full timeout to get going.
    lastActivityAt.current = Date.now();
    setIsOnBreak(false);
    setBreakEndsAt(null);

    if (!uid || !orgId) return;
    try {
      const busRef = doc(db, 'orgs', orgId, 'buses', uid);
      await setDoc(busRef, { onBreak: false, breakEndsAt: null, updatedAt: serverTimestamp() }, { merge: true });
    } catch (err) {
      console.error('endBreak: failed to update bus doc', err);
    }
  };

  // Heartbeat: while sharing, send the newest position if the write interval
  // held it back and the bus has since stopped, and re-send it if nothing has
  // been written recently. Doesn't touch lastActivityAt, so the inactivity auto-stop
  // still fires for a bus that genuinely hasn't moved in 15 min. writeBusDoc
  // skips while on break, so this never clears onBreak.
  useEffect(() => {
    if (!isSharing) return;

    const interval = setInterval(async () => {
      const uid = currentUid.current;
      const coords = smoothedCoords.current;
      if (!uid || !coords) return;
      const now = Date.now();
      const hasUnsentFix = coords !== lastWrittenCoords.current;
      if (!shouldSendHeartbeat(now, lastWrittenAt.current, hasUnsentFix)) return;
      // Claim the slot before awaiting, as in the GPS callback.
      lastWrittenAt.current = now;
      lastWrittenCoords.current = coords;
      try {
        await writeBusDoc(uid, coords);
      } catch (err) {
        console.error('Heartbeat write failed:', err);
      }
    }, HEARTBEAT_CHECK_MS);

    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSharing, orgId]);

  // Auto-stop: inactivity timeout + schedule enforcement
  useEffect(() => {
    if (!isSharing) return;

    const interval = setInterval(async () => {
      // Inactivity check
      if (shouldStopForInactivity(Date.now(), lastActivityAt.current, isPausedRef.current)) {
        Notifications.scheduleNotificationAsync({
          content: {
            title: 'Location Sharing Stopped',
            body: 'No movement detected for 15 minutes. Location sharing has been turned off.',
          },
          trigger: null,
        });
        try { await stopSharing(); } catch (err) { console.error('Inactivity auto-stop failed:', err); }
        return;
      }

      // Schedule enforcement — only applies when a route is assigned
      const routeId = currentRouteIdRef.current;
      if (routeId) {
        const route = orgRoutesRef.current.find((r) => r.id === routeId) ?? null;
        if (route?.schedule && !isRouteActive(route, new Date(), orgTimezoneRef.current)) {
          Notifications.scheduleNotificationAsync({
            content: {
              title: 'Location Sharing Stopped',
              body: 'Service hours have ended for this route. Location sharing has been turned off.',
            },
            trigger: null,
          });
          try { await stopSharing(); } catch (err) { console.error('Schedule auto-stop failed:', err); }
        }
      }
    }, INACTIVITY_CHECK_MS);

    return () => clearInterval(interval);
  }, [isSharing]);

  return (
    <LocationContext.Provider value={{ isSharing, startSharing, setSharingRouteId, stopSharing, isOnBreak, breakEndsAt, breaksTakenThisShift, startBreak, endBreak }}>
      {children}
    </LocationContext.Provider>
  );
};

export const useLocationSharing = () => useContext(LocationContext);
