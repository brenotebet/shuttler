// DriverScreen.tsx
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Alert, Modal, View, StyleSheet, TouchableOpacity, Animated, ScrollView, ActivityIndicator, Linking, TextInput, Platform } from 'react-native'
import { Text } from '../components/Text';
import InfoBanner from '../components/InfoBanner';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { useRoleTour, useRoleTourReport } from '../src/components/RoleTour';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/StackNavigator';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import { useLocationSharing } from '../location/LocationContext';
import { useDriver } from '../drivercontext/DriverContext';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  limit,
  getDoc,
  getDocs,
  writeBatch,
  orderBy,
  runTransaction,
  increment,
  Timestamp,
} from 'firebase/firestore';
import { db, auth } from '../firebase/firebaseconfig';
import { SHUTTLER_API_URL } from '../config';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { showAlert } from '../src/utils/alerts';
import { showToast } from '../src/components/Toast';
import { notifyStudentArrived, notifyStudentApproaching, notifyStudentCompleted, notifyStudentRequestCancelled } from '../src/utils/pushNotifications';
import {
  BACKGROUND_COLOR,
  PRIMARY_COLOR,
  DANGER_COLOR,
  WHITE,
  BLACK,
  GRAY_50,
  GRAY_100,
  GRAY_200,
  GRAY_300,
  GRAY_400,
  GRAY_500,
  GRAY_600,
  GRAY_700,
  GRAY_900,
  SUCCESS_BG_SUBTLE,
  WARNING_BG_STRONG,
  WARNING_BORDER,
  WARNING_COLOR,
  WARNING_TEXT,
} from '../src/constants/theme';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { STUDENT_REQUEST_TTL_MS, FRESHNESS_WINDOW_SECONDS, STALE_WINDOW_SECONDS } from '../src/constants/stops';
import { getPlanLimits, planFor } from '../src/constants/planLimits';
import { useOrg, Stop, Route } from '../src/org/OrgContext';
import { isRouteActive, getTodayScheduleText, getNextOpenText } from '../src/utils/scheduleUtils';
import { requestMatchesBusRoute } from '../src/utils/routeDisplay';
import { describeBusPosition, busPositionLabel } from '../src/utils/busPosition';
import { useAuth } from '../src/auth/AuthProvider';
import { useFirstLoginOnboarding } from '../src/hooks/useFirstLoginOnboarding';
import { hapticDriverOnline } from '../src/utils/haptics';
import { STOP_REQUEST_CHANNEL_ID, STOP_REQUEST_SOUND } from '../src/hooks/usePushToken';
import { borderRadius } from '../src/styles/common';

const ARRIVE_RADIUS_FT = 75;
const EXIT_RADIUS_FT = 180;
const DWELL_SECONDS = 30;
const PROXIMITY_POLL_MS = 5000;
const TTL_SWEEP_MS = 30000;

function feetToMeters(feet: number) {
  return feet * 0.3048;
}

const ARRIVE_RADIUS_M = feetToMeters(ARRIVE_RADIUS_FT);
const EXIT_RADIUS_M = feetToMeters(EXIT_RADIUS_FT);
// "Bus on the way" heads-up: fires once when the bus crosses ~0.5 mi from a
// requested stop, so the rider has time to walk over before it arrives.
const APPROACH_RADIUS_FT = 2600;
const APPROACH_RADIUS_M = feetToMeters(APPROACH_RADIUS_FT);
// Average shuttle pace including stops (~15 km/h) — only used for the rough
// "about N min" estimate in the heads-up push, never shown as a precise ETA.
const SHUTTLE_PACE_M_PER_MIN = 250;
const NEAREST_STOP_RADIUS_FT = 300;
const NEAREST_STOP_RADIUS_M = feetToMeters(NEAREST_STOP_RADIUS_FT);

function isActiveStopStatus(status: unknown): status is 'pending' | 'accepted' {
  return status === 'pending' || status === 'accepted';
}

function isExpiredRequest(r: any) {
  const expiresAtMs = typeof r?.expiresAtMs === 'number' ? r.expiresAtMs : null;
  if (expiresAtMs !== null) return Date.now() >= expiresAtMs;

  const createdAtMs = r?.createdAt?.toMillis?.() ?? null;
  if (!createdAtMs) return false;
  return Date.now() - createdAtMs >= STUDENT_REQUEST_TTL_MS;
}

function isExpiredRequestAt(r: any, nowMs: number) {
  const expiresAtMs = typeof r?.expiresAtMs === 'number' ? r.expiresAtMs : null;
  if (expiresAtMs !== null) return nowMs >= expiresAtMs;

  const createdAtMs = r?.createdAt?.toMillis?.() ?? null;
  if (!createdAtMs) return false;
  return nowMs - createdAtMs >= STUDENT_REQUEST_TTL_MS;
}

function formatTimeAgo(inputMs: number) {
  const diff = Math.max(0, Date.now() - inputMs);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

type VehicleSlotResult =
  | { ok: true }
  | { ok: false; limit: number; online: number }
  | null; // backend unreachable or errored — caller falls back to its own count

// Asks the backend for one of the plan's vehicle slots (POST
// /driver/claim-vehicle-slot), which counts the buses on the road and claims
// a slot in one transaction — so two drivers starting together can't both
// squeeze past the cap.
async function claimVehicleSlot(): Promise<VehicleSlotResult> {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return null;
    const res = await fetch(`${SHUTTLER_API_URL}/driver/claim-vehicle-slot`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) return { ok: true };
    if (res.status === 409) {
      const body = await res.json().catch(() => ({}));
      if (body?.error === 'vehicle_limit' && typeof body.limit === 'number' && typeof body.online === 'number') {
        return { ok: false, limit: body.limit, online: body.online };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function isDriverRole(role: unknown) {
  return role === 'driver' || role === 'admin';
}

function getDistanceInMeters(lat1: number, lon1: number, lat2: number, lon2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function getNearestStop(lat: number, lon: number, stops: Stop[]) {
  if (stops.length === 0) return null;
  let nearest = stops[0];
  let minDist = Infinity;
  stops.forEach((stop) => {
    const dist = getDistanceInMeters(lat, lon, stop.latitude, stop.longitude);
    if (dist < minDist) { minDist = dist; nearest = stop; }
  });
  return nearest;
}

function nextStopFromNearest(nearestStopId: string | null, stops: Stop[]) {
  if (stops.length === 0) return null;
  if (!nearestStopId) return stops[0];
  const idx = stops.findIndex((stop) => stop.id === nearestStopId);
  if (idx < 0) return stops[0];
  return stops[(idx + 1) % stops.length];
}

export default function DriverScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { isSharing, startSharing, setSharingRouteId, stopSharing, isOnBreak, breakEndsAt, breaksTakenThisShift, startBreak, endBreak } = useLocationSharing();
  const [occupancy, setOccupancy] = useState<'open' | 'filling' | 'full'>('open');
  const { driverId, loading } = useDriver();
  const { org } = useOrg();
  const { role: authRole } = useAuth();
  const { primaryColor } = useOrgTheme();
  useFirstLoginOnboarding();
  const orgStops: Stop[] = org?.stops ?? [];
  const orgRoutes = org?.routes ?? [];
  const orgId = org?.orgId ?? '';

  const [isToggling, setIsToggling] = useState(false);
  const [showBreakSheet, setShowBreakSheet] = useState(false);
  const [breakCountdown, setBreakCountdown] = useState<string | null>(null);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const manuallySelectedRoute = useRef(false);
  // The route an admin assigned this driver (defaultRouteId on their user doc).
  const [assignedRouteId, setAssignedRouteId] = useState<string | null>(null);
  const [hasLocationPermission, setHasLocationPermission] = useState(true);
  const [busOnline, setBusOnline] = useState(false);
  const [activeBusIds, setActiveBusIds] = useState<string[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [clockTick, setClockTick] = useState(Date.now());

  const [boardingCount, setBoardingCount] = useState(0);
  const [showBoardingCard, setShowBoardingCard] = useState(false);
  const [isSavingBoarding, setIsSavingBoarding] = useState(false);
  const [totalBoardedSession, setTotalBoardedSession] = useState(0);
  const [todayBoardedTotal, setTodayBoardedTotal] = useState(0);
  const [shiftStartMs, setShiftStartMs] = useState<number | null>(null);
  const [showShiftCard, setShowShiftCard] = useState(true);
  const [expandedStopId, setExpandedStopId] = useState<string | null>(null);
  // Fleet Overview is dispatcher info — expanded for admins, collapsed for drivers.
  const [showFleetOverview, setShowFleetOverview] = useState(authRole === 'admin');
  useEffect(() => {
    if (authRole === 'admin') setShowFleetOverview(true);
  }, [authRole]);

  type OtherBusRaw = { id: string; latitude: number; longitude: number; routeId: string | null; isFresh: boolean };
  const [otherBusesRaw, setOtherBusesRaw] = useState<OtherBusRaw[]>([]);
  const [otherDriverNames, setOtherDriverNames] = useState<Record<string, string>>({});
  const otherNameInFlightRef = useRef<Set<string>>(new Set());
  // Last stop each other bus was seen at, so a bus between stops reads
  // "Left X → Y" instead of "at" whichever stop is nearest.
  const otherBusLastStopRef = useRef<Record<string, string>>({});
  const boardingSlideAnim = useRef(new Animated.Value(0)).current;
  const [boardingCardHeight, setBoardingCardHeight] = useState(220);

  const [userNameByUid, setUserNameByUid] = useState<Record<string, string>>({});
  const userLookupInFlightRef = useRef<Set<string>>(new Set());

  const busLocationsRef = useRef<{
    [id: string]: {
      latitude: number;
      longitude: number;
      lastUpdated: Date;
      isFresh: boolean;
      secondsAgo: number;
    };
  }>({});
  const lastCoords = useRef<{ [id: string]: { latitude: number; longitude: number } }>({});
  const proximityStateRef = useRef<
    Record<
      string,
      {
        arrivalStartMs: number | null;
        lastOutsideMs: number | null;
        servicedReady: boolean;
        arrivedAtWritten: boolean;
        approachWritten: boolean;
      }
    >
  >({});
  const arrivalWritesInFlightRef = useRef<Set<string>>(new Set());
  const approachWritesInFlightRef = useRef<Set<string>>(new Set());
  const completionWritesInFlightRef = useRef<Set<string>>(new Set());
  const expiryWritesInFlightRef = useRef<Set<string>>(new Set());
  const seenRequestIdsRef = useRef<Set<string>>(new Set());

  const driverCoords = driverId ? (busLocationsRef.current[driverId] ?? null) : null;

  // Break countdown tick
  useEffect(() => {
    if (!isOnBreak || !breakEndsAt) {
      setBreakCountdown(null);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, breakEndsAt.getTime() - Date.now());
      const mins = Math.floor(remaining / 60000);
      const secs = Math.floor((remaining % 60000) / 1000);
      setBreakCountdown(`${mins}:${secs.toString().padStart(2, '0')}`);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [isOnBreak, breakEndsAt]);

  // "Allow drivers to choose their route" is off: drivers drive the route an
  // admin assigned them and can't pick another (firestore.rules enforces
  // this on the bus doc). Admins can always choose.
  const routeLocked = org?.driversChooseRoute === false && authRole !== 'admin';

  // Resolve the active route. A one-route org uses it automatically. With
  // several routes: when locked, the assigned route; otherwise the driver's
  // choice (an admin-assigned default pre-selects it). No routes → null.
  const activeRoute = useMemo(() => {
    if (orgRoutes.length === 0) return null;
    if (orgRoutes.length === 1) return orgRoutes[0];
    const id = routeLocked ? assignedRouteId : selectedRouteId;
    return orgRoutes.find((r) => r.id === id) ?? null;
  }, [orgRoutes, selectedRouteId, assignedRouteId, routeLocked]);
  // With several routes, a driver can't go online without one.
  const needsRouteChoice = orgRoutes.length > 1 && !activeRoute;

  // Haptic the moment sharing actually starts (startSharing can return
  // without going online, e.g. when location permission is denied).
  const wasSharingRef = useRef(isSharing);
  useEffect(() => {
    if (isSharing && !wasSharingRef.current) hapticDriverOnline();
    wasSharingRef.current = isSharing;
  }, [isSharing]);

  // While online, service-hours checks follow the route being driven —
  // whether the driver switched or an admin changed their default.
  useEffect(() => {
    if (isSharing) setSharingRouteId(activeRoute?.id ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSharing, activeRoute?.id]);

  // Online and the route being driven goes away — an admin deleted it, or
  // (with routes assigned) removed this driver's assignment. The bus then has
  // no route, so tell the driver instead of leaving them on a route-less bus.
  // When routes are assigned the driver can't pick one, so go offline.
  const lastDrivenRouteRef = useRef<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!isSharing) { lastDrivenRouteRef.current = null; return; }
    if (activeRoute) { lastDrivenRouteRef.current = { id: activeRoute.id, name: activeRoute.name }; return; }
    const lost = lastDrivenRouteRef.current;
    if (!lost || orgRoutes.length < 2) return;
    lastDrivenRouteRef.current = null;
    const deleted = !orgRoutes.some((r) => r.id === lost.id);
    const what = deleted ? `"${lost.name}" was removed by your admin.` : `Your admin removed your route assignment ("${lost.name}").`;
    if (routeLocked) {
      void stopSharing();
      Alert.alert('Route removed', `${what} You're offline until they assign you a route.`);
    } else {
      Alert.alert('Route removed', `${what} Pick the route you're driving under Route Progress — until then riders don't see which route you're on.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSharing, activeRoute?.id, orgRoutes, routeLocked]);

  // Route chip tapped. While online, confirm first: riders see the bus move
  // to the new route.
  const chooseRoute = (route: Route) => {
    if (routeLocked || route.id === activeRoute?.id) return;
    const apply = () => {
      manuallySelectedRoute.current = true;
      setSelectedRouteId(route.id);
    };
    if (!isSharing) { apply(); return; }
    Alert.alert(
      `Switch to ${route.name}?`,
      `Riders will see your bus on ${route.name}.` +
        (myRequests.length > 0
          ? ` You still have ${myRequests.length} open stop request${myRequests.length !== 1 ? 's' : ''}.`
          : ''),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Switch Route', onPress: apply },
      ],
    );
  };

  // Watch the driver's user doc for admin-assigned route changes + write public profile
  // once on mount so students see the driver's name when they tap the bus.
  const didWritePublicProfile = useRef(false);
  useEffect(() => {
    if (!driverId || !orgId) return;
    return onSnapshot(
      doc(db, 'orgs', orgId, 'users', driverId),
      (snap) => {
        if (!snap.exists()) return;

        // Write public display name once on first snapshot
        if (!didWritePublicProfile.current) {
          didWritePublicProfile.current = true;
          const storedName: string | null = snap.data()?.displayName ?? auth.currentUser?.displayName ?? null;
          if (storedName) {
            setDoc(
              doc(db, 'orgs', orgId, 'publicUsers', driverId),
              { displayName: storedName, updatedAt: serverTimestamp() },
              { merge: true },
            ).catch(() => {});
          }
        }

        // Apply admin-assigned default route only when the driver hasn't manually
        // picked a different route themselves. (When routes are locked the
        // assignment is used directly — see activeRoute.)
        const defaultRouteId: string | undefined = snap.data()?.defaultRouteId;
        setAssignedRouteId(defaultRouteId ?? null);
        if (defaultRouteId && !manuallySelectedRoute.current) {
          setSelectedRouteId(defaultRouteId);
        }
      },
      () => {},
    );
  }, [driverId, orgId]);

  // If the selected route was deleted by an admin, clear the stale ID so the
  // driver is asked to choose a route again.
  useEffect(() => {
    if (!selectedRouteId) return;
    if (!orgRoutes.find((r) => r.id === selectedRouteId)) {
      setSelectedRouteId(null);
    }
  }, [orgRoutes, selectedRouteId]);

  // Keep the bus doc's routeId field in sync so MapScreen can do route-aware bus matching.
  useEffect(() => {
    if (!driverId || !orgId) return;
    const routeId = activeRoute?.id ?? null;
    void setDoc(
      doc(db, 'orgs', orgId, 'buses', driverId),
      { routeId },
      { merge: true },
    );
  }, [activeRoute?.id, driverId, orgId]);

  // Ordered stop list: follows the active route's stopIds, falls back to orgStops if no routes.
  const routeOrderedStops: Stop[] = useMemo(() => {
    if (!activeRoute) return orgStops;
    const stopById = new Map(orgStops.map((s) => [s.id, s]));
    return activeRoute.stopIds
      .map((id) => stopById.get(id))
      .filter((s): s is Stop => s !== undefined);
  }, [activeRoute, orgStops]);

  const nearestStop = useMemo(() => {
    if (!driverCoords) return null;
    const stop = getNearestStop(driverCoords.latitude, driverCoords.longitude, routeOrderedStops);
    if (!stop) return null;
    const dist = getDistanceInMeters(driverCoords.latitude, driverCoords.longitude, stop.latitude, stop.longitude);
    return dist <= NEAREST_STOP_RADIUS_M ? stop : null;
  }, [driverCoords?.latitude, driverCoords?.longitude, routeOrderedStops]);

  const nextStop = useMemo(
    () => nextStopFromNearest(nearestStop?.id ?? null, routeOrderedStops),
    [nearestStop?.id, routeOrderedStops],
  );

  const otherBusesDisplay = useMemo(() => {
    const stopById = new Map(orgStops.map((s) => [s.id, s]));
    return otherBusesRaw.map((bus) => {
      const route = orgRoutes.find((r) => r.id === bus.routeId) ?? null;
      const routeStops: Stop[] = route
        ? route.stopIds.map((id) => stopById.get(id)).filter((s): s is Stop => s !== undefined)
        : orgStops;
      const position = describeBusPosition(
        bus.latitude,
        bus.longitude,
        routeStops,
        otherBusLastStopRef.current[bus.id] ?? null,
        // The exit radius, not the arrival one: other buses arrive here only
        // every ~4 s (≈45 m at campus speed), which can skip a 23 m circle
        // when a bus drives past a stop without stopping.
        EXIT_RADIUS_M,
      );
      if (position?.kind === 'at') otherBusLastStopRef.current[bus.id] = position.stop.id;
      return {
        id: bus.id,
        driverName: otherDriverNames[bus.id] ?? null,
        routeName: route?.name ?? null,
        currentStop: busPositionLabel(position),
        nextStop: position && position.kind !== 'near' ? position.next?.name ?? null : null,
        isFresh: bus.isFresh,
      };
    });
  }, [otherBusesRaw, orgRoutes, orgStops, otherDriverNames]);

  const activeRequests = useMemo(
    () => requests.filter((req) => isActiveStopStatus(req?.status)).filter((req) => !isExpiredRequest(req)),
    [requests, clockTick],
  );

  // Ref so interval callbacks always see the latest list without restarting every second.
  // The expiry sweep uses this org-wide list; everything that serves riders
  // uses myRequests below.
  const activeRequestsRef = useRef(activeRequests);
  useEffect(() => {
    activeRequestsRef.current = activeRequests;
  }, [activeRequests]);

  // Requests this bus serves: made on the route it's driving (or without a
  // route). At a stop shared by several routes (an airport terminal) another
  // route's bus must not count, arrive for, or complete a rider who asked for
  // a different route — see requestMatchesBusRoute.
  const myRouteId = activeRoute?.id ?? null;
  const myRequests = useMemo(
    () => activeRequests.filter((req) => requestMatchesBusRoute(req?.routeId, myRouteId)),
    [activeRequests, myRouteId],
  );
  const myRequestsRef = useRef(myRequests);
  useEffect(() => {
    myRequestsRef.current = myRequests;
  }, [myRequests]);

  const countsByStopId = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const stop of orgStops) counts[stop.id] = 0;

    for (const req of myRequests) {
      const stopId = req?.stop?.id ?? req?.stopId;
      if (!stopId) continue;
      counts[stopId] = (counts[stopId] ?? 0) + 1;
    }

    return counts;
  }, [myRequests]);

  // Active requests grouped by stop, newest first — shown inline under Route Progress rows.
  const requestsByStopId = useMemo(() => {
    const byStop: Record<string, any[]> = {};
    for (const req of myRequests) {
      const stopId = req?.stop?.id ?? req?.stopId;
      if (!stopId) continue;
      (byStop[stopId] = byStop[stopId] ?? []).push(req);
    }
    for (const list of Object.values(byStop)) {
      list.sort((a, b) => (b?.createdAt?.toMillis?.() ?? 0) - (a?.createdAt?.toMillis?.() ?? 0));
    }
    return byStop;
  }, [myRequests]);


  useEffect(() => {
    const timer = setInterval(() => setClockTick(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (loading || !driverId || !orgId) return;

    const uid = auth.currentUser?.uid;
    if (!uid || uid !== driverId) return;

    let cancelled = false;
    let unsubBus: (() => void) | undefined;
    let unsubRequests: (() => void) | undefined;

    (async () => {
      if (!isDriverRole(authRole) || cancelled) return;

      const { status } = await Location.requestForegroundPermissionsAsync();
      setHasLocationPermission(status === 'granted');

      unsubBus = onSnapshot(
        collection(db, 'orgs', orgId, 'buses'),
        (snapshot) => {
          const buses = snapshot.docs
            .map((docSnap) => {
              const data: any = docSnap.data({ serverTimestamps: 'estimate' });
              const ts =
                data?.updatedAt?.toDate?.() ||
                data?.lastSeen?.toDate?.() ||
                (typeof data?.updatedAt === 'string' ? new Date(data.updatedAt) : null) ||
                (typeof data?.lastSeen === 'string' ? new Date(data.lastSeen) : null) ||
                null;

              if (!ts || Number.isNaN(ts.getTime())) return null;
              if (data?.online !== true) return null;
              if (typeof data?.latitude !== 'number' || typeof data?.longitude !== 'number') return null;

              return {
                id: docSnap.id,
                latitude: data.latitude as number,
                longitude: data.longitude as number,
                timestamp: ts as Date,
                routeId: typeof data?.routeId === 'string' ? data.routeId : null,
              };
            })
            .filter(Boolean)
            .map((bus: any) => {
              const secondsAgo = (Date.now() - bus.timestamp.getTime()) / 1000;
              return { ...bus, secondsAgo };
            });

          const freshBuses = buses.filter((bus) => bus.secondsAgo < FRESHNESS_WINDOW_SECONDS);
          const visibleBuses = buses
            .filter((bus) => bus.secondsAgo < STALE_WINDOW_SECONDS)
            .filter((bus) => bus.id === driverId);

          setBusOnline(freshBuses.some((bus) => bus.id === driverId));

          const nextLocations: {
            [id: string]: {
              latitude: number;
              longitude: number;
              lastUpdated: Date;
              isFresh: boolean;
              secondsAgo: number;
            };
          } = {};

          visibleBuses.forEach((bus) => {
            lastCoords.current[bus.id] = { latitude: bus.latitude, longitude: bus.longitude };
            nextLocations[bus.id] = {
              latitude: bus.latitude,
              longitude: bus.longitude,
              lastUpdated: bus.timestamp,
              isFresh: bus.secondsAgo < FRESHNESS_WINDOW_SECONDS,
              secondsAgo: bus.secondsAgo,
            };
          });

          busLocationsRef.current = nextLocations;
          setActiveBusIds(Object.keys(nextLocations));

          // Other online buses for the fleet overview tile
          const otherOnline = buses
            .filter((bus: any) => bus.id !== driverId && bus.secondsAgo < STALE_WINDOW_SECONDS)
            .map((bus: any) => ({
              id: bus.id as string,
              latitude: bus.latitude as number,
              longitude: bus.longitude as number,
              routeId: (bus.routeId as string | null) ?? null,
              isFresh: bus.secondsAgo < FRESHNESS_WINDOW_SECONDS,
            }));
          setOtherBusesRaw(otherOnline);
        },
        (err) => {
          console.error('buses snapshot error', (err as any)?.message);
        },
      );

      const expireRequestIfNeeded = async (item: any) => {
        if (!item?.id || !isExpiredRequest(item) || expiryWritesInFlightRef.current.has(item.id)) return;

        expiryWritesInFlightRef.current.add(item.id);
        try {
          await runTransaction(db, async (tx) => {
            const ref = doc(db, 'orgs', orgId, 'stopRequests', item.id);
            const snap = await tx.get(ref);
            if (!snap.exists()) return;

            const current = snap.data() as any;
            if (!isActiveStopStatus(current?.status)) return;
            if (!isExpiredRequestAt(current, Date.now())) return;

            tx.update(ref, {
              status: 'cancelled',
              cancelledAt: serverTimestamp(),
              cancelledReason: 'ttl_expired_15m',
            });
          });
        } catch (err) {
          console.error('Failed to expire request on driver feed', err);
        } finally {
          expiryWritesInFlightRef.current.delete(item.id);
        }
      };

      unsubRequests = onSnapshot(
        query(
          collection(db, 'orgs', orgId, 'stopRequests'),
          where('status', 'in', ['pending', 'accepted']),
          orderBy('createdAt', 'desc'),
          limit(200),
        ),
        (snapshot) => {
          if (snapshot.metadata.fromCache) return;
          const rows = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
          rows.forEach((row) => {
            if (isExpiredRequest(row)) void expireRequestIfNeeded(row);
          });
          setRequests(rows);
        },
        (err) => {
          console.error('stopRequests snapshot error', (err as any)?.message);
        },
      );
    })();

    return () => {
      cancelled = true;
      if (unsubBus) unsubBus();
      if (unsubRequests) unsubRequests();
    };
  }, [driverId, loading, authRole, orgId]);

  useEffect(() => {
    const activeIds = new Set(activeRequests.map((r) => r.id));
    Object.keys(proximityStateRef.current).forEach((id) => {
      if (!activeIds.has(id)) delete proximityStateRef.current[id];
    });
  }, [activeRequests]);

  // Keep the seats selector in sync with the bus doc (e.g. after an app restart
  // mid-shift, or when startSharing resets occupancy to 'open').
  useEffect(() => {
    if (!driverId || !orgId) return;
    const unsub = onSnapshot(doc(db, 'orgs', orgId, 'buses', driverId), (snap) => {
      const value = snap.data()?.occupancy;
      if (value === 'open' || value === 'filling' || value === 'full') setOccupancy(value);
    });
    return () => unsub();
  }, [driverId, orgId]);

  const setBusOccupancy = useCallback((value: 'open' | 'filling' | 'full') => {
    setOccupancy(value);
    if (!driverId || !orgId) return;
    setDoc(doc(db, 'orgs', orgId, 'buses', driverId), { occupancy: value }, { merge: true })
      .catch((err) => console.error('Failed to update bus occupancy', err));
  }, [driverId, orgId]);

  useEffect(() => {
    if (!isSharing || !driverId) return;

    const markArrivedIfNeeded = async (requestId: string) => {
      if (arrivalWritesInFlightRef.current.has(requestId)) return;
      arrivalWritesInFlightRef.current.add(requestId);

      try {
        let studentUid: string | null = null;
        let stopName: string | null = null;
        let stopId: string | null = null;

        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', requestId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (!isActiveStopStatus(current?.status)) return;
          if (isExpiredRequestAt(current, Date.now())) return;
          if (current?.arrivedAt) return;
          studentUid = current.studentUid ?? null;
          stopName = current.stop?.name ?? null;
          stopId = current.stop?.id ?? current.stopId ?? null;
          tx.update(ref, { arrivedAt: serverTimestamp() });
        });

        if (studentUid) {
          void notifyStudentArrived(orgId, studentUid, stopName ?? 'your stop', stopId ?? undefined);
        }
      } catch (err) {
        console.error('Failed to set arrivedAt on stop request', err);
      } finally {
        arrivalWritesInFlightRef.current.delete(requestId);
      }
    };

    const markApproachingIfNeeded = async (requestId: string, distanceM: number) => {
      if (approachWritesInFlightRef.current.has(requestId)) return;
      approachWritesInFlightRef.current.add(requestId);

      try {
        let studentUid: string | null = null;
        let stopName: string | null = null;
        let stopId: string | null = null;

        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', requestId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (!isActiveStopStatus(current?.status)) return;
          if (isExpiredRequestAt(current, Date.now())) return;
          if (current?.approachingAt || current?.arrivedAt) return;
          studentUid = current.studentUid ?? null;
          stopName = current.stop?.name ?? null;
          stopId = current.stop?.id ?? current.stopId ?? null;
          tx.update(ref, { approachingAt: serverTimestamp() });
        });

        if (studentUid) {
          const etaMinutes = Math.max(1, Math.round(distanceM / SHUTTLE_PACE_M_PER_MIN));
          void notifyStudentApproaching(orgId, studentUid, stopName ?? 'your stop', stopId ?? undefined, etaMinutes);
        }
      } catch (err) {
        console.error('Failed to set approachingAt on stop request', err);
      } finally {
        approachWritesInFlightRef.current.delete(requestId);
      }
    };

    const completeRequestIfEligible = async (requestId: string, driverUid: string) => {
      if (completionWritesInFlightRef.current.has(requestId)) return;
      completionWritesInFlightRef.current.add(requestId);

      try {
        let studentUid: string | null = null;
        let stopName: string | null = null;

        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', requestId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (!isActiveStopStatus(current?.status)) return;
          if (isExpiredRequestAt(current, Date.now())) return;
          studentUid = current.studentUid ?? null;
          stopName = current.stop?.name ?? null;

          // Waiting near the stop and leaving doesn't prove anyone got on
          // (the rider may have walked off). A rider with an account is
          // asked to confirm, like the boarding-count flow; the request keeps
          // completedReason 'proximity_drive_by' so an unanswered one counts
          // as unconfirmed, not as a pickup (isUnconfirmedDriveBy).
          tx.update(ref, studentUid
            ? {
                status: 'awaiting_confirmation',
                confirmationExpiresAtMs: Date.now() + 5 * 60 * 1000,
                completedReason: 'proximity_drive_by',
                driverUid: current?.driverUid ?? current?.driverId ?? driverUid,
              }
            : {
                status: 'completed',
                completedAt: serverTimestamp(),
                completedReason: 'proximity_drive_by',
                driverUid: current?.driverUid ?? current?.driverId ?? driverUid,
              });
        });

        if (studentUid) {
          void notifyStudentCompleted(orgId, studentUid, stopName ?? 'your stop', true);
        }
        if (stopName) {
          showToast(`Left ${stopName}. Rider asked to confirm pickup`, 'success');
        }
      } catch (err) {
        console.error('Failed to complete stop request from proximity', err);
      } finally {
        completionWritesInFlightRef.current.delete(requestId);
      }
    };

    const tick = () => {
      const driverLoc = busLocationsRef.current[driverId] ?? lastCoords.current[driverId];
      if (!driverLoc) return;
      const nowMs = Date.now();

      myRequestsRef.current.forEach((req) => {
        if (!req?.id || !isActiveStopStatus(req?.status)) return;

        if (isExpiredRequestAt(req, nowMs)) {
          // Expiry itself is owned by the standalone TTL sweep below, which
          // runs regardless of sharing state (this proximity loop only runs
          // while isSharing is true). Just stop tracking proximity for a
          // request that's about to be cancelled.
          delete proximityStateRef.current[req.id];
          return;
        }

        const stopLat = req?.stop?.latitude;
        const stopLon = req?.stop?.longitude;
        if (typeof stopLat !== 'number' || typeof stopLon !== 'number') return;

        const distanceM = getDistanceInMeters(driverLoc.latitude, driverLoc.longitude, stopLat, stopLon);
        const withinArrive = distanceM <= ARRIVE_RADIUS_M;
        const beyondExit = distanceM >= EXIT_RADIUS_M;

        const state =
          proximityStateRef.current[req.id] ??
          {
            arrivalStartMs: null,
            lastOutsideMs: null,
            servicedReady: false,
            arrivedAtWritten: Boolean(req?.arrivedAt),
            approachWritten: Boolean(req?.approachingAt),
          };
        let nextState = { ...state };

        // Heads-up fires once per request, only outside the arrival radius
        // (inside it the "Bus Arriving" notification covers the rider).
        if (
          !withinArrive
          && distanceM <= APPROACH_RADIUS_M
          && !nextState.approachWritten
          && !req?.approachingAt
          && !req?.arrivedAt
        ) {
          nextState.approachWritten = true;
          void markApproachingIfNeeded(req.id, distanceM);
        }

        if (withinArrive) {
          nextState.lastOutsideMs = null;
          if (nextState.arrivalStartMs === null) nextState.arrivalStartMs = nowMs;
          if (!nextState.arrivedAtWritten && !req?.arrivedAt) {
            nextState.arrivedAtWritten = true;
            void markArrivedIfNeeded(req.id);
          }

          if (nextState.arrivalStartMs !== null && nowMs - nextState.arrivalStartMs >= DWELL_SECONDS * 1000) {
            nextState.servicedReady = true;
          }
        } else if (nextState.arrivalStartMs !== null) {
          if (nextState.lastOutsideMs === null) {
            nextState.lastOutsideMs = nowMs;
          } else if (nowMs - nextState.lastOutsideMs >= PROXIMITY_POLL_MS * 2) {
            nextState.arrivalStartMs = null;
            nextState.lastOutsideMs = null;
          }
        }

        if (beyondExit && nextState.servicedReady) {
          void completeRequestIfEligible(req.id, driverId);
          delete proximityStateRef.current[req.id];
          return;
        }

        proximityStateRef.current[req.id] = nextState;
      });
    };

    tick();
    const interval = setInterval(tick, PROXIMITY_POLL_MS);
    return () => clearInterval(interval);
  }, [driverId, isSharing, orgId]);

  useEffect(() => {
    if (!driverId) return;
    const timer = setInterval(() => {
      activeRequestsRef.current.forEach((item) => {
        if (!item?.id || !isExpiredRequest(item) || expiryWritesInFlightRef.current.has(item.id)) return;
        expiryWritesInFlightRef.current.add(item.id);
        void runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', item.id);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (!isActiveStopStatus(current?.status)) return;
          if (!isExpiredRequestAt(current, Date.now())) return;
          tx.update(ref, {
            status: 'cancelled',
            cancelledAt: serverTimestamp(),
            cancelledReason: 'ttl_expired_15m',
          });
        })
          .catch((err) => {
            console.error('Failed to expire request from timer', err);
          })
          .finally(() => {
            expiryWritesInFlightRef.current.delete(item.id);
          });
      });
    }, TTL_SWEEP_MS);

    return () => clearInterval(timer);
  }, [driverId, orgId]);

  useEffect(() => {
    if (!showBoardingCard) {
      Animated.timing(boardingSlideAnim, { toValue: 0, duration: 200, useNativeDriver: true }).start();
      return;
    }
    Animated.timing(boardingSlideAnim, { toValue: 1, duration: 300, useNativeDriver: true }).start();
  }, [showBoardingCard, boardingSlideAnim]);

  const refreshTodayBoardings = async () => {
    if (!driverId || !orgId) return;
    try {
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      const snap = await getDocs(
        query(
          collection(db, 'orgs', orgId, 'boardingCounts'),
          where('driverUid', '==', driverId),
          where('createdAt', '>=', Timestamp.fromDate(midnight)),
          // Matches the (driverUid ASC, createdAt DESC) index; without it the
          // implicit ASC order needs an index that isn't deployed.
          orderBy('createdAt', 'desc'),
        ),
      );
      let total = 0;
      snap.docs.forEach((d) => {
        total += d.data()?.count ?? 0;
      });
      setTodayBoardedTotal(total);
    } catch (e) {
      console.error('refreshTodayBoardings failed', e);
    }
  };

  useEffect(() => {
    if (isSharing) {
      setTotalBoardedSession(0);
      setShiftStartMs(Date.now());
      refreshTodayBoardings();
    } else {
      setShiftStartMs(null);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSharing]);

  useEffect(() => {
    if (!isSharing) return;
    const pending = requests.filter((r) => isActiveStopStatus(r?.status) && !isExpiredRequest(r));
    // Only alert for requests this bus serves (its route) — see myRequests.
    const newOnes = pending.filter((r) => !seenRequestIdsRef.current.has(r.id)
      && requestMatchesBusRoute(r?.routeId, myRouteId));
    if (newOnes.length > 0) {
      const stopName = newOnes[0].stop?.name ?? 'a stop';
      const body =
        newOnes.length === 1
          ? `New request at ${stopName}`
          : `${newOnes.length} new stop requests`;
      Notifications.scheduleNotificationAsync({
        // `kind` makes App.tsx's foreground handler play the sound.
        content: { title: 'Shuttler', body, sound: STOP_REQUEST_SOUND, data: { kind: 'driver_stop_request_alert' } },
        // Android takes the sound from the channel; iOS from `sound` above.
        trigger: Platform.OS === 'android' ? { channelId: STOP_REQUEST_CHANNEL_ID } : null,
      });
    }
    pending.forEach((r) => seenRequestIdsRef.current.add(r.id));
    requests.forEach((r) => seenRequestIdsRef.current.add(r.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, isSharing]);

  // ✅ UPDATED: Load names from /publicUsers instead of /users
  useEffect(() => {
    const missingUids = activeRequests
      .map((req) => req?.studentUid)
      .filter(
        (uid): uid is string =>
          Boolean(uid) && !userNameByUid[uid] && !userLookupInFlightRef.current.has(uid),
      );

    missingUids.forEach((uid) => {
      userLookupInFlightRef.current.add(uid);

      void getDoc(doc(db, 'orgs', orgId, 'publicUsers', uid))
        .then((snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as any;
          const displayName = typeof data?.displayName === 'string' ? data.displayName : null;
          if (!displayName) return;
          setUserNameByUid((prev) => ({ ...prev, [uid]: displayName }));
        })
        .catch((err) => {
          console.error('Failed to load public user profile for feed', err);
        })
        .finally(() => {
          userLookupInFlightRef.current.delete(uid);
        });
    });
  }, [activeRequests, userNameByUid]);

  // Load first names for other drivers shown in the fleet overview tile
  useEffect(() => {
    if (!orgId) return;
    const toFetch = otherBusesRaw.filter(
      (b) => !otherDriverNames[b.id] && !otherNameInFlightRef.current.has(b.id),
    );
    toFetch.forEach((b) => {
      otherNameInFlightRef.current.add(b.id);
      void getDoc(doc(db, 'orgs', orgId, 'publicUsers', b.id))
        .then((snap) => {
          const name: string = snap.data()?.displayName ?? 'Driver';
          const firstName = name.split(' ')[0] || 'Driver';
          setOtherDriverNames((prev) => ({ ...prev, [b.id]: firstName }));
        })
        .catch(() => {})
        .finally(() => otherNameInFlightRef.current.delete(b.id));
    });
  }, [otherBusesRaw, orgId]);

  // The bus reached the stop but the rider isn't there (asked too early, or
  // walked off). Cancels as a no-show so the request stops counting as a
  // waiting rider, and the report can tell these apart from skipped stops.
  const handleNoShowRequest = useCallback((reqId: string, studentUid: string | null, stopName: string) => {
    Alert.alert(
      'No one at this stop?',
      `The student at ${stopName} will be told the bus came by and can request again when they're at the stop.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Mark no-show',
          style: 'destructive',
          onPress: async () => {
            if (!orgId) return;
            try {
              await updateDoc(doc(db, 'orgs', orgId, 'stopRequests', reqId), {
                status: 'cancelled',
                cancelledReason: 'driver_no_show',
                cancelledAt: serverTimestamp(),
              });
              if (studentUid) {
                void notifyStudentRequestCancelled(orgId, studentUid, 'driver_no_show');
              }
            } catch (e) {
              console.error('[no-show request]', e);
            }
          },
        },
      ],
    );
  }, [orgId]);

  const handleSkipRequest = useCallback((reqId: string, studentUid: string | null, stopName: string) => {
    Alert.alert(
      "Can't reach this stop?",
      `The student at ${stopName} will be notified and can request again on the next pass.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: "Skip request",
          style: 'destructive',
          onPress: async () => {
            if (!orgId) return;
            try {
              await updateDoc(doc(db, 'orgs', orgId, 'stopRequests', reqId), {
                status: 'cancelled',
                cancelledReason: 'driver_skipped',
                cancelledAt: serverTimestamp(),
              });
              if (studentUid) {
                void notifyStudentRequestCancelled(orgId, studentUid, 'driver_skipped');
              }
            } catch (e) {
              console.error('[skip request]', e);
            }
          },
        },
      ],
    );
  }, [orgId]);

  const saveBoardingCount = async () => {
    if (!driverId || isSavingBoarding) return;
    setIsSavingBoarding(true);

    const loc = lastCoords.current[driverId] ?? busLocationsRef.current[driverId];
    if (!loc) {
      showAlert('Driver location unavailable');
      return;
    }

    const nearest = getNearestStop(loc.latitude, loc.longitude, orgStops);
    if (!nearest) {
      showAlert('No stops configured for this org.');
      return;
    }

    // Only close out as many requests as were actually counted as boarded —
    // oldest first — so an under-count (bus fills up before everyone boards)
    // leaves the remaining riders' requests untouched instead of silently
    // marking them complete too.
    const requestsAtStop = myRequests
      .filter((req) => {
        const stopId = req?.stop?.id ?? req?.stopId;
        return stopId === nearest.id;
      })
      .sort((a, b) => (a?.createdAt?.toMillis?.() ?? 0) - (b?.createdAt?.toMillis?.() ?? 0))
      .slice(0, boardingCount);

    try {
      const batch = writeBatch(db);

      const boardingRef = doc(collection(db, 'orgs', orgId, 'boardingCounts'));
      batch.set(boardingRef, {
        driverUid: driverId,
        stopId: nearest.id,
        stopName: nearest.name,
        stopLat: nearest.latitude,
        stopLng: nearest.longitude,
        count: boardingCount,
        completedRequestIds: requestsAtStop.map((r) => r.id),
        createdAt: serverTimestamp(),
      });

      requestsAtStop.forEach((req) => {
        if (req.studentUid) {
          // Rider has an account — ask them to confirm before marking completed
          batch.update(doc(db, 'orgs', orgId, 'stopRequests', req.id), {
            status: 'awaiting_confirmation',
            confirmationExpiresAtMs: Date.now() + 5 * 60 * 1000,
            // Overwrites a 'proximity_drive_by' left behind when the rider
            // answered "not yet" to an earlier drive-by: the driver logged
            // this boarding, so it counts even if left unanswered.
            completedReason: 'driver_boarding_save',
            driverUid: req?.driverUid ?? req?.driverId ?? driverId,
          });
        } else {
          batch.update(doc(db, 'orgs', orgId, 'stopRequests', req.id), {
            status: 'completed',
            completedAt: serverTimestamp(),
            completedReason: 'driver_boarding_save',
            driverUid: req?.driverUid ?? req?.driverId ?? driverId,
          });
        }
      });

      batch.update(doc(db, 'orgs', orgId, 'buses', driverId), {
        totalStudentsBoarded: increment(boardingCount),
      });

      await batch.commit();

      requestsAtStop.forEach((req) => {
        if (req.studentUid) {
          void notifyStudentCompleted(orgId, req.studentUid, nearest.name);
        }
      });

      setTotalBoardedSession((prev) => prev + boardingCount);
      void refreshTodayBoardings();
      showAlert('Boarding count saved!');
      setShowBoardingCard(false);
      setBoardingCount(0);
    } catch (error) {
      console.error('Failed to save boarding count:', error);
      showAlert('Failed to save boarding count');
    } finally {
      setIsSavingBoarding(false);
    }
  };

  if (loading || !driverId) return null;


  const breakSettings = org?.breakSettings;
  const canTakeBreak = isSharing && !isOnBreak && breakSettings?.enabled === true && breaksTakenThisShift < (breakSettings?.breaksPerShift ?? 0);
  const breakDurationOptions: number[] = [];
  if (breakSettings?.maxMinutes) {
    for (let m = 5; m <= breakSettings.maxMinutes; m += 5) breakDurationOptions.push(m);
  }
  const breakRowVisible = isSharing && (isOnBreak || canTakeBreak);
  const headerHeight = (breakRowVisible ? 112 : 74) + (isSharing ? 38 : 0) + insets.top;

  // First-login tour. The cards it points at can be below the fold, so
  // scroll each one up under the header before it's highlighted.
  const tour = useRoleTour();
  const driverFocused = useIsFocused();
  useRoleTourReport(driverFocused, ['shareToggle', 'currentStop', 'routeProgress']);
  const scrollRef = useRef<ScrollView>(null);
  const tourCardY = useRef<{ currentStop?: number; routeProgress?: number }>({});
  const tourTarget = tour.step?.target;
  useEffect(() => {
    if (tourTarget !== 'currentStop' && tourTarget !== 'routeProgress') return;
    const y = tourCardY.current[tourTarget];
    if (y == null) return;
    // Instant, under the dim: an animated scroll makes the highlight chase the card.
    scrollRef.current?.scrollTo({ y: Math.max(0, y - headerHeight - 12), animated: false });
    const t = setTimeout(tour.relayout, 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tourTarget]);

  return (
    <SafeAreaView edges={['left', 'right']} style={styles.root}>
      {/* Break duration picker modal */}
      <Modal visible={showBreakSheet} transparent animationType="slide" onRequestClose={() => setShowBreakSheet(false)}>
        <TouchableOpacity style={styles.breakSheetOverlay} activeOpacity={1} onPress={() => setShowBreakSheet(false)}>
          <View style={styles.breakSheet}>
            <Text style={styles.breakSheetTitle}>How long is your break?</Text>
            <Text style={styles.breakSheetHint}>
              {breaksTakenThisShift > 0
                ? `${breaksTakenThisShift} of ${breakSettings?.breaksPerShift ?? 1} break${(breakSettings?.breaksPerShift ?? 1) > 1 ? 's' : ''} used this shift. `
                : ''}
              Pending stop requests will be cancelled.
            </Text>
            <View style={styles.breakDurationRow}>
              {breakDurationOptions.map((mins) => (
                <TouchableOpacity
                  key={mins}
                  style={[styles.breakDurationChip, { borderColor: primaryColor }]}
                  onPress={async () => {
                    setShowBreakSheet(false);
                    await startBreak(mins);
                  }}
                >
                  <Text style={[styles.breakDurationChipText, { color: primaryColor }]}>{mins} min</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TouchableOpacity style={styles.breakSheetCancel} onPress={() => setShowBreakSheet(false)}>
              <Text style={styles.breakSheetCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>

      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <View style={styles.headerTopRow}>
          <View>
            <Text style={styles.headerTitle}>{authRole === 'admin' ? 'Fleet Dashboard' : 'Driver Dashboard'}</Text>
            {activeRoute && (
              <Text style={styles.headerSubtitle}>
                <Icon name="route" size={12} color={activeRoute.color ?? GRAY_500} /> {isSharing ? 'Driving: ' : ''}{activeRoute.name} · {routeOrderedStops.length} stop{routeOrderedStops.length !== 1 ? 's' : ''}
              </Text>
            )}
            {needsRouteChoice && (
              <Text style={[styles.headerSubtitle, styles.headerSubtitleWarn]}>
                <Icon name="route" size={12} color={WARNING_TEXT} /> {routeLocked ? 'No route assigned yet' : isSharing ? 'Pick the route you\'re driving' : 'Choose your route to go online'}
              </Text>
            )}
          </View>
          <TouchableOpacity
          ref={tour.target('shareToggle')}
          style={[styles.shareButton, { backgroundColor: primaryColor }, isToggling && styles.shareButtonDisabled]}
          disabled={isToggling}
          onPress={async () => {
            if (!driverId) {
              showAlert('Driver ID missing');
              return;
            }
            setIsToggling(true);
            try {
              if (isSharing) {
                if (myRequests.length > 0) {
                  await new Promise<void>((resolve, reject) => {
                    Alert.alert(
                      'Stop sharing your location?',
                      `${myRequests.length} rider${myRequests.length !== 1 ? 's are' : ' is'} waiting on you. If no other bus is on your route, going offline will cancel ${myRequests.length !== 1 ? 'their requests' : 'their request'}.`,
                      [
                        { text: 'Cancel', style: 'cancel', onPress: () => reject(new Error('cancelled')) },
                        { text: 'Stop Sharing', style: 'destructive', onPress: () => resolve() },
                      ],
                    );
                  });
                }
                await stopSharing();
              } else {
                // A route is required whenever the org has routes.
                if (needsRouteChoice) {
                  if (routeLocked) {
                    Alert.alert(
                      'No route assigned',
                      'Your admin assigns routes for your organization. Ask them to assign you one in Org Setup → Users, then tap Start Sharing.',
                    );
                  } else {
                    Alert.alert(
                      'Choose your route',
                      'Pick the route you\'re driving under Route Progress, then tap Start Sharing.',
                    );
                  }
                  return;
                }
                if (orgRoutes.length > 1 && activeRoute && !routeLocked) {
                  await new Promise<void>((resolve, reject) => {
                    Alert.alert(
                      `Go online on ${activeRoute.name}?`,
                      'Riders will see your bus on this route. You can switch routes later.',
                      [
                        { text: 'Change Route', style: 'cancel', onPress: () => reject(new Error('cancelled')) },
                        { text: 'Go Online', onPress: () => resolve() },
                      ],
                    );
                  });
                }

                // Service hours are firm: a driver can't go online on a route
                // outside its hours (checked before claiming a vehicle slot, so
                // nothing is held). There used to be a "Go Online Anyway"
                // override, but the schedule auto-stop in LocationContext took
                // the bus offline again within a minute, and riders can't
                // request a closed route either. To run outside the usual
                // hours, an admin extends the route's hours.
                const routeToCheck = activeRoute;
                if (routeToCheck?.schedule && !isRouteActive(routeToCheck, new Date(), org?.timezone)) {
                  const todayText = getTodayScheduleText(routeToCheck, new Date(), org?.timezone);
                  const nextOpen = getNextOpenText(routeToCheck, new Date(), org?.timezone);
                  Alert.alert(
                    'Outside Service Hours',
                    [
                      `${routeToCheck.name} isn't running right now, so you can't go online on it.`,
                      [todayText, nextOpen].filter(Boolean).join(' · '),
                      'To drive outside these hours, ask your admin to update the route\'s hours.',
                    ].filter(Boolean).join('\n\n'),
                  );
                  return;
                }

                // Check vehicle limit before going online. The backend's count
                // is authoritative; if it can't be reached, fall back to
                // counting here rather than keeping the bus off the road.
                const limits = getPlanLimits(org?.subscriptionPlan, org?.subscriptionStatus, org?.limitOverrides);
                const slot = await claimVehicleSlot();
                let otherOnline: number | null = null;
                if (slot && !slot.ok) {
                  otherOnline = slot.online;
                } else if (!slot && limits.maxVehicles !== Infinity) {
                  const busSnap = await getDocs(
                    query(
                      collection(db, 'orgs', orgId, 'buses'),
                      where('online', '==', true),
                    ),
                  );
                  const now = Date.now();
                  const counted = busSnap.docs.filter((d) => {
                    if (d.id === driverId) return false;
                    const data = d.data({ serverTimestamps: 'estimate' });
                    const tsMs = data?.updatedAt?.toMillis?.() ?? data?.lastSeen?.toMillis?.() ?? null;
                    if (tsMs === null) return false;
                    return (now - tsMs) / 1000 < STALE_WINDOW_SECONDS;
                  }).length;
                  if (counted >= limits.maxVehicles) otherOnline = counted;
                }
                if (otherOnline !== null) {
                  const maxVehicles = slot && !slot.ok ? slot.limit : limits.maxVehicles;
                  const next = planFor('maxVehicles', otherOnline + 1); // buses already online + this one
                  Alert.alert(
                    'Vehicle limit reached',
                    `Your ${limits.label} plan allows up to ${maxVehicles} vehicles online at once. ` +
                      (next
                        ? `You need the ${next.label} plan (${next.price}) or higher to put more vehicles on the road.`
                        : 'Contact us about an Enterprise plan sized for your fleet.'),
                    [
                      {
                        text: 'Manage Billing',
                        onPress: () => navigation.navigate('AdminOrgSetup', { initialTab: 'billing' }),
                      },
                      { text: 'OK', style: 'cancel' },
                    ],
                  );
                  return;
                }
                await startSharing(activeRoute?.id);
              }
            } catch (err: any) {
              if (err?.message !== 'cancelled') {
                console.error(err);
                showAlert('Error toggling location sharing');
              }
            } finally {
              setIsToggling(false);
            }
          }}
        >
          {isToggling ? (
            <ActivityIndicator size="small" color={WHITE} />
          ) : (
            <Icon name={isSharing ? 'gps-off' : 'gps-fixed'} size={22} color={WHITE} />
          )}
          <Text style={styles.shareButtonText}>
            {isToggling ? (isSharing ? 'Stopping...' : 'Starting...') : isSharing ? 'Stop Sharing' : 'Start Sharing'}
          </Text>
          </TouchableOpacity>
        </View>

        {/* Break row — shown only when sharing */}
        {isSharing && (
          <View style={styles.breakRow}>
            {isOnBreak ? (
              <>
                <View style={styles.breakBadge}>
                  <Icon name="free-breakfast" size={14} color={WARNING_TEXT} />
                  <Text style={styles.breakBadgeText}>On Break {breakCountdown ? `· ${breakCountdown}` : ''}</Text>
                </View>
                <TouchableOpacity style={[styles.endBreakButton, { borderColor: primaryColor }]} onPress={endBreak}>
                  <Text style={[styles.endBreakButtonText, { color: primaryColor }]}>End Break</Text>
                </TouchableOpacity>
              </>
            ) : canTakeBreak ? (
              <TouchableOpacity style={[styles.breakButton, { backgroundColor: primaryColor + '18', borderColor: primaryColor + '60' }]} onPress={() => setShowBreakSheet(true)}>
                <Icon name="free-breakfast" size={15} color={primaryColor} />
                <Text style={[styles.breakButtonText, { color: primaryColor }]}>Take a Break</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        )}

        {/* Seats row — riders see this on the map, so they know before walking over */}
        {isSharing && (
          <View style={styles.occupancyRow}>
            <Text style={styles.occupancyLabel}>Seats</Text>
            {([
              { value: 'open', label: 'Available', color: PRIMARY_COLOR },
              { value: 'filling', label: 'Filling up', color: WARNING_COLOR },
              { value: 'full', label: 'Full', color: DANGER_COLOR },
            ] as const).map((opt) => {
              const selected = occupancy === opt.value;
              return (
                <TouchableOpacity
                  key={opt.value}
                  style={[
                    styles.occupancyChip,
                    selected && { backgroundColor: `${opt.color}18`, borderColor: opt.color },
                  ]}
                  onPress={() => setBusOccupancy(opt.value)}
                >
                  <Text style={[styles.occupancyChipText, selected && { color: opt.color, fontWeight: '700' }]}>
                    {opt.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </View>

      <ScrollView ref={scrollRef} contentContainerStyle={[styles.scrollContent, { paddingTop: headerHeight + 12, paddingBottom: 140 }]}>
        {authRole === 'admin' && org?.reviewStatus === 'pending' && (
          <InfoBanner
            variant="warning"
            icon="hourglass-empty"
            title="Your Shuttler application is under review. You'll receive an email once it's approved."
          />
        )}

        {authRole === 'admin' && orgStops.length === 0 && (
          <InfoBanner
            variant="neutral"
            icon="add-location-alt"
            title="No stops configured yet. Tap to set up stops →"
            onPress={() => navigation.navigate('AdminOrgSetup')}
          />
        )}

        {org?.subscriptionStatus === 'past_due' && (
          <InfoBanner
            variant="error"
            icon="warning"
            title={
              authRole === 'admin'
                ? 'Payment failed — subscription is past due.'
                : 'Service may be interrupted — contact your administrator.'
            }
            action={authRole === 'admin' ? { label: 'Fix billing →', onPress: () => navigation.navigate('AdminOrgSetup') } : undefined}
          />
        )}

        {!isSharing && hasLocationPermission && (
          <InfoBanner
            variant="neutral"
            icon="gps-off"
            title={"You are offline — tap \"Start Sharing\" to go online."}
          />
        )}

        {isSharing && !activeBusIds.includes(driverId) && hasLocationPermission && (
          <InfoBanner
            variant="warning"
            loading
            title="Location sharing on — your position will appear on the map in a moment."
          />
        )}

        {isSharing && activeBusIds.includes(driverId) && !busOnline && hasLocationPermission && (
          <InfoBanner
            variant="error"
            icon="signal-wifi-off"
            title="Your position hasn't updated recently — riders may not see you. Check your connection."
          />
        )}

        {!hasLocationPermission && (
          <InfoBanner
            variant="error"
            icon="location-off"
            title="Location permission denied. Enable it to share your position."
            action={{ label: 'Open Settings →', onPress: () => Linking.openSettings() }}
          />
        )}

        <View
          ref={tour.target('currentStop')}
          collapsable={false}
          onLayout={(e) => { tourCardY.current.currentStop = e.nativeEvent.layout.y; }}
          style={styles.cardLarge}
        >
          <Text style={styles.cardTitle}>Current Stop</Text>
          <Text style={[styles.cardMainValue, { color: primaryColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65}>
            {nearestStop?.name ?? (driverCoords ? 'En route…' : 'Waiting for location...')}
          </Text>
          <Text style={styles.cardMeta}>Active requests: {nearestStop ? countsByStopId[nearestStop.id] ?? 0 : 0}</Text>
          <Text style={styles.cardMeta}>
            Next: {nextStop ? `${nextStop.name} • ${countsByStopId[nextStop.id] ?? 0} request${(countsByStopId[nextStop.id] ?? 0) !== 1 ? 's' : ''}` : '—'}
          </Text>

          <TouchableOpacity
            style={[styles.actionButton, { backgroundColor: primaryColor }, (!isSharing || !nearestStop) && styles.actionButtonDisabled]}
            onPress={() => {
              if (!isSharing) {
                showAlert('Turn on location sharing before adding students.', 'Location required');
                return;
              }
              if (!nearestStop) {
                showAlert('You must be within 300 ft of a stop to add students.', 'Not at a stop');
                return;
              }
              setShowBoardingCard(true);
            }}
          >
            <Text style={styles.actionButtonText}>
              {!isSharing ? 'Go online first' : !nearestStop ? 'Drive to a stop' : 'Add Students'}
            </Text>
          </TouchableOpacity>
        </View>

        <View
          ref={tour.target('routeProgress')}
          collapsable={false}
          onLayout={(e) => { tourCardY.current.routeProgress = e.nativeEvent.layout.y; }}
          style={styles.card}
        >
          <Text style={styles.cardTitle}>Route Progress</Text>

          {needsRouteChoice && (
            <Text style={styles.emptyText}>
              {routeLocked
                ? 'Your admin assigns routes. Ask them to assign you one to go online.'
                : isSharing
                  ? 'Pick the route you\'re driving so riders see your bus on it.'
                  : 'Choose the route you\'re driving to go online.'}
            </Text>
          )}

          {orgRoutes.length > 1 && !routeLocked && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.routePickerScroll}
              contentContainerStyle={styles.routePickerContent}
            >
              {orgRoutes.map((route) => {
                const isSelected = activeRoute?.id === route.id;
                const chipColor = route.color ?? primaryColor;
                return (
                  <TouchableOpacity
                    key={route.id}
                    style={[styles.routeChip, { borderColor: chipColor }, isSelected && { backgroundColor: chipColor }]}
                    onPress={() => chooseRoute(route)}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: isSelected }}
                  >
                    <Text style={[styles.routeChipText, { color: chipColor }, isSelected && styles.routeChipTextSelected]}>
                      {route.name}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          )}

          {activeRoute && orgRoutes.length === 1 && (
            <Text style={styles.routeSingleName}>{activeRoute.name}</Text>
          )}

          {activeRoute && orgRoutes.length > 1 && routeLocked && (
            <View style={styles.routeLockedRow}>
              <View style={[styles.routeLockedDot, { backgroundColor: activeRoute.color ?? primaryColor }]} />
              <Text style={styles.routeSingleName}>{activeRoute.name}</Text>
              <Icon name="lock" size={13} color={GRAY_500} style={{ marginBottom: 8 }} />
              <Text style={styles.routeLockedHint}>Assigned by your admin</Text>
            </View>
          )}

          {routeOrderedStops.length === 0 && (
            <Text style={styles.emptyText}>No stops configured. Ask your admin to set up stops.</Text>
          )}
          {routeOrderedStops.map((stop, index) => {
            const isCurrent = stop.id === nearestStop?.id;
            const isNext = stop.id === nextStop?.id;
            const stopRequests = requestsByStopId[stop.id] ?? [];
            const isExpanded = expandedStopId === stop.id && stopRequests.length > 0;
            return (
              <View key={stop.id}>
                <TouchableOpacity
                  style={[styles.routeRow, isCurrent && styles.routeCurrent, isCurrent && { backgroundColor: `${primaryColor}14` }, isNext && styles.routeNext]}
                  onPress={() => setExpandedStopId((prev) => (prev === stop.id ? null : stop.id))}
                  disabled={stopRequests.length === 0}
                  activeOpacity={0.7}
                >
                  <View style={styles.routeRowLeft}>
                    <Text style={styles.routeIndex}>{index + 1}</Text>
                    <View>
                      <Text style={styles.routeName}>{stop.name}</Text>
                      <Text style={styles.routeHint}>{isCurrent ? 'You are here' : isNext ? 'Next stop' : 'Upcoming'}</Text>
                    </View>
                  </View>
                  <View style={styles.routeRowRight}>
                    <View style={[styles.badge, { backgroundColor: primaryColor }]}>
                      <Text style={styles.badgeText}>{stopRequests.length}</Text>
                    </View>
                    {stopRequests.length > 0 && (
                      <Icon name={isExpanded ? 'expand-less' : 'expand-more'} size={18} color={GRAY_400} />
                    )}
                  </View>
                </TouchableOpacity>

                {isExpanded && (
                  <View style={styles.routeRequests}>
                    {stopRequests.map((req) => {
                      const createdAtMs = req?.createdAt?.toMillis?.() ?? Date.now();
                      const displayName = req?.studentUid ? userNameByUid[req.studentUid] : null;
                      const studentLabel = displayName ?? req?.studentEmail?.split('@')[0] ?? 'Student';
                      return (
                        <View key={req.id} style={styles.feedRow}>
                          <View style={styles.feedRowInfo}>
                            <Text style={styles.feedStudent}>{studentLabel}</Text>
                            <Text style={styles.feedMeta}>Requested {formatTimeAgo(createdAtMs)}</Text>
                          </View>
                          {req?.arrivedAt ? (
                            <TouchableOpacity
                              style={styles.feedSkipBtn}
                              onPress={() => handleNoShowRequest(req.id, req.studentUid ?? null, stop.name)}
                              hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
                              accessibilityLabel={`No one here, mark ${studentLabel} as a no-show`}
                            >
                              <Text style={styles.feedSkipText}>No one here</Text>
                            </TouchableOpacity>
                          ) : (
                            <TouchableOpacity
                              style={styles.feedSkipBtn}
                              onPress={() => handleSkipRequest(req.id, req.studentUid ?? null, stop.name)}
                              hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
                            >
                              <Text style={styles.feedSkipText}>Skip</Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            );
          })}
        </View>

        {isSharing && (
          <TouchableOpacity
            style={styles.shiftCard}
            onPress={() => setShowShiftCard((v) => !v)}
            activeOpacity={0.8}
          >
            <View style={styles.shiftCardHeader}>
              <View style={styles.shiftCardTitleRow}>
                <Icon name="timer" size={18} color={primaryColor} />
                <Text style={styles.cardTitle}>My Shift</Text>
              </View>
              <View style={styles.shiftChevron}>
                <Icon name={showShiftCard ? 'expand-less' : 'expand-more'} size={20} color={primaryColor} />
              </View>
            </View>
            {showShiftCard && (
              <View style={styles.shiftStats}>
                <View style={styles.shiftStat}>
                  <Text style={[styles.shiftStatValue, { color: primaryColor }]}>{totalBoardedSession}</Text>
                  <Text style={styles.shiftStatLabel}>This session</Text>
                </View>
                <View style={styles.shiftStatDivider} />
                <View style={styles.shiftStat}>
                  <Text style={[styles.shiftStatValue, { color: primaryColor }]}>{todayBoardedTotal}</Text>
                  <Text style={styles.shiftStatLabel}>Today total</Text>
                </View>
                <View style={styles.shiftStatDivider} />
                <View style={styles.shiftStat}>
                  <Text style={[styles.shiftStatValue, { color: primaryColor }]}>
                    {shiftStartMs
                      ? (() => {
                          const mins = Math.floor((Date.now() - shiftStartMs) / 60000);
                          return mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h ${mins % 60}m`;
                        })()
                      : '—'}
                  </Text>
                  <Text style={styles.shiftStatLabel}>Time online</Text>
                </View>
              </View>
            )}
          </TouchableOpacity>
        )}

        {otherBusesDisplay.length > 0 && (
          <View style={styles.card}>
            <TouchableOpacity
              style={styles.fleetHeader}
              onPress={() => setShowFleetOverview((v) => !v)}
              activeOpacity={0.8}
            >
              <Text style={styles.cardTitle}>Fleet Overview</Text>
              <View style={styles.routeRowRight}>
                <Text style={styles.feedMeta}>
                  {otherBusesDisplay.length} other bus{otherBusesDisplay.length !== 1 ? 'es' : ''} online
                </Text>
                <Icon name={showFleetOverview ? 'expand-less' : 'expand-more'} size={20} color={GRAY_400} />
              </View>
            </TouchableOpacity>
            {showFleetOverview && otherBusesDisplay.map((bus, idx) => (
              <View
                key={bus.id}
                style={[
                  styles.otherBusRow,
                  idx === otherBusesDisplay.length - 1 && { borderBottomWidth: 0 },
                ]}
              >
                <View style={styles.otherBusHeader}>
                  <Icon
                    name="directions-bus"
                    size={16}
                    color={bus.isFresh ? primaryColor : GRAY_400}
                  />
                  <Text style={styles.otherBusName}>{bus.driverName ?? 'Driver'}</Text>
                  {bus.routeName ? (
                    <View style={[styles.otherBusRouteBadge, { backgroundColor: primaryColor + '18' }]}>
                      <Text style={[styles.otherBusRouteBadgeText, { color: primaryColor }]}>{bus.routeName}</Text>
                    </View>
                  ) : null}
                </View>
                <View style={styles.otherBusStops}>
                  <Icon name="place" size={13} color={GRAY_400} />
                  <Text style={styles.otherBusStopLabel}>{bus.currentStop}</Text>
                  {bus.nextStop ? (
                    <>
                      <Icon name="arrow-forward" size={13} color={GRAY_300} />
                      <Text style={styles.otherBusStopLabel}>{bus.nextStop}</Text>
                    </>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        )}

      </ScrollView>

      {showBoardingCard && (
        <Animated.View
          onLayout={(e) => setBoardingCardHeight(e.nativeEvent.layout.height)}
          style={[
            styles.bottomCard,
            {
              transform: [
                {
                  translateY: boardingSlideAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [boardingCardHeight, 0],
                  }),
                },
              ],
              opacity: boardingSlideAnim,
            },
          ]}
        >
          <Text style={styles.cardTitle}>Students Boarding</Text>

          <View style={styles.counterRow}>
            <TouchableOpacity style={[styles.counterButton, { backgroundColor: primaryColor }]} onPress={() => setBoardingCount(Math.max(0, boardingCount - 1))}>
              <Text style={styles.counterButtonText}>−</Text>
            </TouchableOpacity>

            <TextInput
              style={styles.countText}
              value={boardingCount > 0 ? String(boardingCount) : ''}
              onChangeText={(v) => {
                const n = parseInt(v.replace(/[^0-9]/g, ''), 10);
                setBoardingCount(isNaN(n) ? 0 : Math.min(999, n));
              }}
              keyboardType="number-pad"
              placeholder="0"
              placeholderTextColor={GRAY_400}
              textAlign="center"
              selectTextOnFocus
            />

            <TouchableOpacity style={[styles.counterButton, { backgroundColor: primaryColor }]} onPress={() => setBoardingCount(boardingCount + 1)}>
              <Text style={styles.counterButtonText}>+</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[styles.actionButton, { backgroundColor: primaryColor }, (isSavingBoarding || boardingCount === 0) && styles.actionButtonDisabled]}
            onPress={saveBoardingCount}
            disabled={isSavingBoarding || boardingCount === 0}
          >
            <Text style={styles.actionButtonText}>{isSavingBoarding ? 'Saving…' : 'Save'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.cancelButton}
            onPress={() => {
              setShowBoardingCard(false);
              setBoardingCount(0);
            }}
          >
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>
        </Animated.View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BACKGROUND_COLOR },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 50,
    paddingBottom: 10,
    paddingHorizontal: 14,
    backgroundColor: BACKGROUND_COLOR,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY_300,
    flexDirection: 'column',
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: { fontSize: 22, fontWeight: '700', color: GRAY_900 },
  headerSubtitle: { fontSize: 12, color: GRAY_500, marginTop: 2 },
  headerSubtitleWarn: { color: WARNING_TEXT, fontWeight: '600' },
  scrollContent: {
    paddingHorizontal: 14,
    gap: 12,
  },
  shareButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: borderRadius.xl,
  },
  shareButtonDisabled: { opacity: 0.65 },
  shareButtonText: {
    color: WHITE,
    fontSize: 14,
    marginLeft: 6,
    fontWeight: '600',
  },
  card: {
    backgroundColor: WHITE,
    borderRadius: 14,
    padding: 14,
  },
  cardLarge: {
    backgroundColor: WHITE,
    borderRadius: 14,
    padding: 16,
  },
  shiftCard: {
    backgroundColor: WHITE,
    borderRadius: 14,
    padding: 14,
    borderWidth: 1.5,
    borderColor: GRAY_200,
  },
  shiftCardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  shiftChevron: {
    width: 32,
    height: 32,
    borderRadius: borderRadius.lg,
    backgroundColor: GRAY_100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shiftCardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  shiftStats: { flexDirection: 'row', marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: GRAY_100 },
  shiftStat: { flex: 1, alignItems: 'center' },
  shiftStatValue: { fontSize: 22, fontWeight: '700' },
  shiftStatLabel: { fontSize: 11, color: GRAY_400, marginTop: 3 },
  shiftStatDivider: { width: 1, backgroundColor: GRAY_200, marginVertical: 4 },
  cardTitle: { fontSize: 18, fontWeight: '700', marginBottom: 6, color: GRAY_900 },
  cardMainValue: { fontSize: 20, fontWeight: '700', marginBottom: 6 },
  cardMeta: { fontSize: 14, color: GRAY_700, marginBottom: 2 },
  actionButton: {
    marginTop: 12,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
  },
  actionButtonText: { color: WHITE, fontSize: 16, fontWeight: '600' },
  actionButtonDisabled: { opacity: 0.45 },
  feedWrap: {},
  feedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY_300,
    gap: 10,
  },
  feedRowInfo: { flex: 1 },
  feedStop: { fontSize: 15, fontWeight: '600', color: GRAY_900 },
  feedMeta: { fontSize: 13, color: GRAY_600, marginTop: 2 },
  feedStudent: { fontSize: 13, color: GRAY_700, marginTop: 2 },
  feedSkipBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: borderRadius.sm,
    borderWidth: 1,
    borderColor: GRAY_200,
    backgroundColor: GRAY_50,
  },
  feedSkipText: { fontSize: 12, fontWeight: '600', color: GRAY_500 },
  emptyText: { fontSize: 14, color: GRAY_500, paddingVertical: 10 },
  routePickerScroll: { marginBottom: 10 },
  routePickerContent: { gap: 8, paddingBottom: 4 },
  routeChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: borderRadius.xl,
    borderWidth: 1.5,
    backgroundColor: WHITE,
  },
  routeChipSelected: {},
  routeChipText: { fontSize: 13, fontWeight: '600' },
  routeChipTextSelected: { color: WHITE },
  routeSingleName: { fontSize: 13, fontWeight: '600', color: GRAY_700, marginBottom: 8 },
  routeLockedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  routeLockedDot: { width: 10, height: 10, borderRadius: 5, marginBottom: 8 },
  routeLockedHint: { fontSize: 12, color: GRAY_500, marginBottom: 8 },
  routeRowLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  routeIndex: { fontSize: 13, fontWeight: '700', color: GRAY_400, minWidth: 20, textAlign: 'center' },
  routeRow: {
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY_200,
  },
  routeCurrent: { backgroundColor: GRAY_100 }, // tinted with the org color inline
  routeNext: { backgroundColor: SUCCESS_BG_SUBTLE },
  routeName: { fontSize: 14, fontWeight: '600', color: GRAY_900 },
  routeHint: { fontSize: 12, color: GRAY_600, marginTop: 2 },
  routeRowRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  routeRequests: { paddingLeft: 30, paddingBottom: 4 },
  fleetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: {
    minWidth: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  badgeText: { color: WHITE, fontWeight: '700' },
  bottomCard: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: BACKGROUND_COLOR,
    padding: 20,
    paddingBottom: 40,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 10,
  },
  counterRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: 12,
  },
  counterButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    justifyContent: 'center',
    alignItems: 'center',
  },
  counterButtonText: { color: WHITE, fontSize: 26, fontWeight: '600', lineHeight: 30 },
  countText: { fontSize: 32, marginHorizontal: 16, fontWeight: '700', color: GRAY_900, minWidth: 64, textAlign: 'center' },
  cancelButton: {
    borderWidth: 1.5,
    borderColor: GRAY_300,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 12,
  },
  cancelButtonText: { color: GRAY_500, fontSize: 16, fontWeight: '600' },

  otherBusRow: {
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: GRAY_200,
  },
  otherBusHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  otherBusName: {
    fontSize: 15,
    fontWeight: '700',
    color: GRAY_900,
    flex: 1,
  },
  otherBusRouteBadge: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  otherBusRouteBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  otherBusStops: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  otherBusStopLabel: {
    fontSize: 13,
    color: GRAY_600,
    fontWeight: '500',
  },

  // Break UI
  breakRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    gap: 8,
  },
  occupancyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    gap: 8,
  },
  occupancyLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: GRAY_500,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginRight: 2,
  },
  occupancyChip: {
    borderWidth: 1.5,
    borderColor: GRAY_200,
    borderRadius: borderRadius.xl,
    paddingHorizontal: 12,
    paddingVertical: 11,
    backgroundColor: WHITE,
  },
  occupancyChipText: {
    fontSize: 13,
    color: GRAY_500,
    fontWeight: '600',
  },
  breakButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: borderRadius.xl,
    borderWidth: 1.5,
  },
  breakButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  breakBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: WARNING_BG_STRONG,
    borderWidth: 1,
    borderColor: WARNING_BORDER,
    borderRadius: borderRadius.xl,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  breakBadgeText: {
    fontSize: 12,
    fontWeight: '600',
    color: WARNING_TEXT,
  },
  endBreakButton: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: borderRadius.xl,
    borderWidth: 1.5,
  },
  endBreakButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },

  // Break sheet modal
  breakSheetOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  breakSheet: {
    backgroundColor: WHITE,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 24,
    paddingBottom: 40,
  },
  breakSheetTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: GRAY_900,
    marginBottom: 6,
  },
  breakSheetHint: {
    fontSize: 13,
    color: GRAY_500,
    marginBottom: 20,
  },
  breakDurationRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 20,
  },
  breakDurationChip: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 24,
    borderWidth: 1.5,
  },
  breakDurationChipText: {
    fontSize: 15,
    fontWeight: '600',
  },
  breakSheetCancel: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  breakSheetCancelText: {
    fontSize: 16,
    color: GRAY_500,
    fontWeight: '500',
  },
});
