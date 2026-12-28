// src/screens/MapScreen.tsx
import React, { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { View, StyleSheet, ActivityIndicator, TouchableOpacity, Animated, Easing, FlatList, TouchableWithoutFeedback, Dimensions, Linking, ScrollView, AppState } from 'react-native'
import { Text } from '../components/Text';
import BusRouteTimeline from '../components/BusRouteTimeline';
import { busEtaChipText } from '../src/utils/busEtaChip';
import { compactBusLine } from '../src/utils/timelineRows';
import AsyncStorage from '@react-native-async-storage/async-storage';

const SCREEN_WIDTH = Dimensions.get('window').width;
import MapView, {
  PROVIDER_GOOGLE,
  MarkerAnimated,
  AnimatedRegion,
  Polyline,
  Polygon,
  Region,
  Marker,
} from 'react-native-maps';
import MapMarker from '../components/MapMarker';
import BusIcon from '../components/BusIcon';
import { hapticBusArrived, hapticRequestSent } from '../src/utils/haptics';
import { grayscaleMapStyle, MAX_LAT_DELTA, MAX_LON_DELTA } from '../src/constants/mapConfig';
import {
  BACKGROUND_COLOR,
  PRIMARY_COLOR,
  DANGER_COLOR,
  TEXT_PRIMARY,
  TEXT_SECONDARY,
  WHITE,
  BLACK,
  GRAY_100,
  GRAY_200,
  GRAY_300,
  GRAY_400,
  GRAY_500,
  GRAY_600,
  GRAY_700,
  GRAY_800,
  GRAY_900,
  DANGER_BG_STRONG,
  SUCCESS_BG,
  SUCCESS_COLOR,
  WARNING_ACCENT,
  WARNING_BG_STRONG,
  WARNING_BORDER,
  WARNING_COLOR,
  WARNING_DARK,
  WARNING_TEXT,
} from '../src/constants/theme';
import * as Location from 'expo-location';
import { StudentTabParamList } from '../tabs/StudentTabs';
import {
  collection,
  query,
  where,
  onSnapshot,
  addDoc,
  serverTimestamp,
  getDocs,
  doc,
  updateDoc,
  orderBy,
  limit,
  getDoc,
  setDoc,
  runTransaction,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth, firestoreReconnector } from '../firebase/firebaseconfig';
import { isFeedStalled } from '../src/utils/firestoreReconnect';
import { createBackgroundPauser } from '../src/utils/backgroundPause';
import Icon from 'react-native-vector-icons/MaterialIcons';
import * as Notifications from 'expo-notifications';
import { showAlert } from '../src/utils/alerts';
import { showToast } from '../src/components/Toast';
import { notifyDriversNewRequest } from '../src/utils/pushNotifications';
import { fetchDirections } from '../src/utils/directions';
import { shouldRefreshDirections, type DirectionsFetchMark } from '../src/utils/directionsRefresh';
import InfoBanner from '../components/InfoBanner';
import AnnouncementBanner from '../components/AnnouncementBanner';
import { STUDENT_REQUEST_TTL_MS, FRESHNESS_WINDOW_SECONDS, LATE_UPDATE_LABEL_SECONDS } from '../src/constants/stops';
import { useIsFocused, useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import { useRoleTour, useRoleTourReport } from '../src/components/RoleTour';
import type { RoleTourTarget } from '../src/utils/roleTour';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../navigation/StackNavigator';
import { useOrg, Route } from '../src/org/OrgContext';
import { useAuth } from '../src/auth/AuthProvider';
import { loadChildProfiles, type ChildProfile } from './ParentChildLinkScreen';
import { reconcileSelectedChild } from '../src/utils/childSelection';
import { isRouteActive, getNextOpenText, getTodayScheduleText, getRunsUntilText } from '../src/utils/scheduleUtils';
import { getBusProgress, AT_STOP_METERS } from '../src/utils/busRoute';
import { nextHeading, glideDurationMs, shouldJumpToPosition, drawnHeading } from '../src/utils/busMotion';
import { pickRideBusId } from '../src/utils/rideBus';
import {
  cameraFollowTarget,
  cameraModeAfterBusCardClosed,
  followAnimationMs,
  FOLLOW_RETARGET_MS,
  type CameraMode,
} from '../src/utils/followCamera';
import { pickVisibleStopLabels, sameIdSet } from '../src/utils/stopLabels';
import { groupOverlappingBuses, sameGroups, type BusGroups } from '../src/utils/busClusters';
import { decodePath, snapToPath } from '../src/utils/routePath';
import {
  getStopMarkerStyle,
  isBusShown,
  parseStoredWatchedRouteIds,
  resolveWatchedRouteIds,
  routeHasServingBus,
  toggleWatchedRoute,
  watchedRoutesLabel,
  type StopMarkerStyle,
} from '../src/utils/routeDisplay';
import { useOrgTheme } from '../src/org/useOrgTheme';
import { usePresence, presenceStyle } from '../src/hooks/usePresence';
import { useFadeOnChange } from '../src/hooks/useFadeOnChange';
import { MOTION } from '../src/constants/motion';
import { useAccessibility } from '../src/contexts/AccessibilityContext';
import { useFirstLoginOnboarding } from '../src/hooks/useFirstLoginOnboarding';
import PickupConfirmModal from '../src/components/PickupConfirmModal';
import ConfirmSheet from '../components/ConfirmSheet';
import BottomSheet from '../components/BottomSheet';
import { borderRadius } from '../src/styles/common';

// A bus marker is shown only while a rider could request a stop: the bus is
// online, its GPS is fresh, and service is open (see visibleBusIds).

// White outline drawn under route lines (see the route lines in the map).
const ROUTE_LINE_CASING = '#ffffffe6';
// Lines of routes the rider isn't watching (mounted, drawn invisible).
const HIDDEN_LINE_COLOR = '#00000000';

// Maximum distance from the nearest stop to allow a pickup request.
// Keeps requests honest — students must physically be on/near campus.
const STOP_REQUEST_RADIUS_M = 400;


type Bounds = { latMin: number; latMax: number; lonMin: number; lonMax: number };

function getStopsBounds(stops: { latitude: number; longitude: number }[]): Bounds {
  let latMin = Infinity,
    latMax = -Infinity,
    lonMin = Infinity,
    lonMax = -Infinity;

  stops.forEach((s) => {
    latMin = Math.min(latMin, s.latitude);
    latMax = Math.max(latMax, s.latitude);
    lonMin = Math.min(lonMin, s.longitude);
    lonMax = Math.max(lonMax, s.longitude);
  });

  if (
    !Number.isFinite(latMin) ||
    !Number.isFinite(latMax) ||
    !Number.isFinite(lonMin) ||
    !Number.isFinite(lonMax)
  ) {
    return { latMin: 0, latMax: 0, lonMin: 0, lonMax: 0 };
  }

  return { latMin, latMax, lonMin, lonMax };
}

function padBounds(b: Bounds, factor = 0.3): Bounds {
  const latPad = (b.latMax - b.latMin) * factor;
  const lonPad = (b.lonMax - b.lonMin) * factor;
  return {
    latMin: b.latMin - latPad,
    latMax: b.latMax + latPad,
    lonMin: b.lonMin - lonPad,
    lonMax: b.lonMax + lonPad,
  };
}

function boundsRegion(bounds: Bounds, pad = 0.18): Region {
  const latCenter = (bounds.latMin + bounds.latMax) / 2;
  const lonCenter = (bounds.lonMin + bounds.lonMax) / 2;

  const latDelta = (bounds.latMax - bounds.latMin) * (1 + pad);
  const lonDelta = (bounds.lonMax - bounds.lonMin) * (1 + pad);

  return {
    latitude: latCenter,
    longitude: lonCenter,
    latitudeDelta: Math.min(Math.max(latDelta, 0.002), MAX_LAT_DELTA),
    longitudeDelta: Math.min(Math.max(lonDelta, 0.002), MAX_LON_DELTA),
  };
}

function clampToBounds(r: Region, b: Bounds): Region {
  return {
    latitude: Math.min(Math.max(r.latitude, b.latMin), b.latMax),
    longitude: Math.min(Math.max(r.longitude, b.lonMin), b.lonMax),
    latitudeDelta: Math.min(r.latitudeDelta, MAX_LAT_DELTA),
    longitudeDelta: Math.min(r.longitudeDelta, MAX_LON_DELTA),
  };
}

// Jarvis march (gift-wrapping) convex hull over lat/lon points
function convexHull(pts: { latitude: number; longitude: number }[]) {
  const n = pts.length;
  if (n < 3) return [...pts];

  // Start from the westernmost (lowest longitude) point
  let start = 0;
  for (let i = 1; i < n; i++) {
    if (pts[i].longitude < pts[start].longitude) start = i;
  }

  const hull: { latitude: number; longitude: number }[] = [];
  let p = start;
  do {
    hull.push(pts[p]);
    let q = (p + 1) % n;
    for (let i = 0; i < n; i++) {
      // Negative cross product → pts[i] is more counter-clockwise than pts[q]
      const cross =
        (pts[q].longitude - pts[p].longitude) * (pts[i].latitude - pts[p].latitude) -
        (pts[q].latitude - pts[p].latitude) * (pts[i].longitude - pts[p].longitude);
      if (cross < 0) q = i;
    }
    p = q;
  } while (p !== start && hull.length <= n);

  return hull;
}

// Expand each hull point outward from the centroid by padMeters
function expandHull(
  hull: { latitude: number; longitude: number }[],
  padMeters = 350,
) {
  if (hull.length === 0) return hull;
  const cx = hull.reduce((s, p) => s + p.latitude, 0) / hull.length;
  const cy = hull.reduce((s, p) => s + p.longitude, 0) / hull.length;
  const latPad = padMeters / 111000;
  const lonPad = padMeters / (111000 * Math.cos((cx * Math.PI) / 180));
  return hull.map((p) => {
    const dlat = p.latitude - cx;
    const dlon = p.longitude - cy;
    const len = Math.sqrt(dlat * dlat + dlon * dlon) || 1e-10;
    return {
      latitude: p.latitude + (dlat / len) * latPad,
      longitude: p.longitude + (dlon / len) * lonPad,
    };
  });
}

// Chaikin smoothing — each iteration cuts corners by replacing every edge
// A→B with two new points at 25% and 75% along the edge, then closing the
// loop. After 3 passes a 3-point triangle becomes a smooth 24-point blob.
function smoothHull(
  pts: { latitude: number; longitude: number }[],
  iterations = 3,
): { latitude: number; longitude: number }[] {
  let result = pts;
  for (let iter = 0; iter < iterations; iter++) {
    const next: { latitude: number; longitude: number }[] = [];
    const n = result.length;
    for (let i = 0; i < n; i++) {
      const a = result[i];
      const b = result[(i + 1) % n];
      next.push({
        latitude: a.latitude * 0.75 + b.latitude * 0.25,
        longitude: a.longitude * 0.75 + b.longitude * 0.25,
      });
      next.push({
        latitude: a.latitude * 0.25 + b.latitude * 0.75,
        longitude: a.longitude * 0.25 + b.longitude * 0.75,
      });
    }
    result = next;
  }
  return result;
}

type BusPopup = {
  etaToYou: string | null;
  lastSeenText: string | null;
  driverName: string | null;
};

export default function MapScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const mapRoute = useRoute<RouteProp<StudentTabParamList, 'Map'>>();
  const focusStopId = mapRoute.params?.focusStopId ?? null;
  const prevFocusStopIdRef = useRef<string | null>(null);
  const { org } = useOrg();
  const { orgId, role } = useAuth();
  const { primaryColor } = useOrgTheme();
  useFirstLoginOnboarding();
  const stops = org?.stops ?? [];
  const orgRoutes = org?.routes ?? [];
  // Decoded road paths per route (stored by Org Setup). Kept in a ref too so
  // the long-lived bus snapshot listener can snap to the latest paths.
  const routePaths = useMemo(() => {
    const map: Record<string, { latitude: number; longitude: number }[]> = {};
    (org?.routes ?? []).forEach((r) => {
      const coords = decodePath(r.path);
      if (coords.length >= 2) map[r.id] = coords;
    });
    return map;
  }, [org?.routes]);
  const routePathsRef = useRef(routePaths);
  routePathsRef.current = routePaths;

  // "Now watching" route filter: one or more routes, or [] for All routes.
  // Saved per org on this device; deleted routes drop out, and a one-route
  // org (or watching every route) means All routes.
  const WATCHED_ROUTE_KEY = `map_watched_route_${orgId ?? 'none'}`;
  const [storedWatchedRouteIds, setStoredWatchedRouteIds] = useState<string[]>([]);
  const [showRoutePicker, setShowRoutePicker] = useState(false);
  useEffect(() => {
    if (!orgId) return;
    AsyncStorage.getItem(WATCHED_ROUTE_KEY)
      .then((raw) => setStoredWatchedRouteIds(parseStoredWatchedRouteIds(raw)))
      .catch(() => {});
  }, [orgId, WATCHED_ROUTE_KEY]);
  const watchRoutes = useCallback((routeIds: string[]) => {
    setStoredWatchedRouteIds(routeIds);
    (routeIds.length > 0
      ? AsyncStorage.setItem(WATCHED_ROUTE_KEY, JSON.stringify(routeIds))
      : AsyncStorage.removeItem(WATCHED_ROUTE_KEY)
    ).catch(() => {});
  }, [WATCHED_ROUTE_KEY]);
  const watchedRouteIds = resolveWatchedRouteIds(storedWatchedRouteIds, orgRoutes);
  const watchedKey = watchedRouteIds.join(',');
  const watchedRoutes = orgRoutes.filter((r) => watchedRouteIds.includes(r.id));

  // Pin color (and route dots / visibility) for every stop, from its routes
  // and the watched route.
  const stopStyles = useMemo(() => {
    const map: Record<string, StopMarkerStyle> = {};
    stops.forEach((s) => {
      map[s.id] = getStopMarkerStyle(s.id, orgRoutes, primaryColor, GRAY_500, watchedRouteIds);
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.stops, org?.routes, primaryColor, watchedKey]);
  // Route lines: routes with a saved road path. The key changes when a
  // route's path or color changes so the line is replaced rather than mutated.
  // Every route with a path is listed (and stays mounted on the map); routes
  // the rider isn't watching are flagged hidden and drawn invisible.
  const routeLines = useMemo(
    () => orgRoutes
      .filter((r) => routePaths[r.id])
      .map((r) => ({
        route: r,
        coords: routePaths[r.id],
        key: `${r.id}-${r.pathKey ?? ''}-${r.color ?? ''}`,
        hidden: watchedRouteIds.length > 0 && !watchedRouteIds.includes(r.id),
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [org?.routes, routePaths, watchedKey],
  );
  const stopStylesRef = useRef(stopStyles);
  stopStylesRef.current = stopStyles;
  // Changes whenever any pin's look changes, to redraw the marker snapshots.
  const stopStylesKey = useMemo(
    () => Object.entries(stopStyles)
      .map(([id, st]) => `${id}:${st.color}:${st.dots.join('/')}:${st.visible ? 1 : 0}`)
      .join('|'),
    [stopStyles],
  );
  // Returns a Firestore CollectionReference scoped to the current org.
  // Throws if orgId is not loaded — callers must only run after org is available.
  const orgCol = (name: string) => {
    if (!orgId) throw new Error(`orgCol('${name}') called before orgId is available`);
    return collection(db, 'orgs', orgId, name);
  };

  // Tick every 60s so schedule-based UI updates without a restart
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setClockTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);

  // True if at least one route with a schedule is currently open, OR if no routes have schedules set
  const serviceIsOpen = useMemo(() => {
    const scheduled = orgRoutes.filter((r) => r.schedule);
    if (scheduled.length === 0) return true;
    return scheduled.some((r) => isRouteActive(r, new Date(), org?.timezone));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgRoutes, clockTick]);

  // Routes not running right now → when they next open (or '' if unknown).
  // Stops on these routes are marked "Not running" in the request list and
  // stop card; requesting them is blocked (see handleRequest).
  const closedRouteNextOpen = useMemo(() => {
    const map: Record<string, string> = {};
    for (const r of orgRoutes) {
      if (r.schedule && !isRouteActive(r, new Date(), org?.timezone)) {
        const t = getNextOpenText(r, new Date(), org?.timezone);
        map[r.id] = t && t !== 'No upcoming hours found' ? t : '';
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgRoutes, clockTick, org?.timezone]);
  const isEntryClosed = (e: { routeId: string | null }) => !!e.routeId && e.routeId in closedRouteNextOpen;

  // Next opening time for the compact "Closed" pill (first scheduled route that has one).
  const closedNextOpenText = useMemo(() => {
    for (const r of orgRoutes) {
      const t = r.schedule ? getNextOpenText(r, new Date(), org?.timezone) : '';
      if (t && t !== 'No upcoming hours found') return t;
    }
    return '';
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgRoutes, clockTick, org?.timezone]);

  // The "Quick pointers" tip shows until the rider closes it once.
  const MAP_TIP_KEY = `map_tip_dismissed_${role ?? 'rider'}`;
  const [showMapTip, setShowMapTip] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem(MAP_TIP_KEY).then((v) => setShowMapTip(v !== '1')).catch(() => setShowMapTip(true));
  }, [MAP_TIP_KEY]);
  const dismissMapTip = useCallback(() => {
    setShowMapTip(false);
    AsyncStorage.setItem(MAP_TIP_KEY, '1').catch(() => {});
  }, [MAP_TIP_KEY]);

  const insets = useSafeAreaInsets();

  const STOPS_BOUNDS = useMemo(() => getStopsBounds(stops), [stops]);
  const PADDED_BOUNDS = useMemo(() => padBounds(STOPS_BOUNDS, 0.3), [STOPS_BOUNDS]);
  const CLAMP_BOUNDS = useMemo(() => padBounds(STOPS_BOUNDS, 0.25), [STOPS_BOUNDS]);
  // Two-pass expansion: expand first so Chaikin has room to round corners,
  // then expand again after smoothing to guarantee all stops sit inside the
  // final shape (Chaikin cuts corners inward by up to ~25% of edge length).
  const campusHull = useMemo(
    () => expandHull(smoothHull(expandHull(convexHull(stops), 500)), 600),
    [stops],
  );
  const INITIAL_REGION = useMemo(() => {
    if (org?.mapCenter) {
      return {
        latitude: org.mapCenter.latitude,
        longitude: org.mapCenter.longitude,
        latitudeDelta: 0.021,
        longitudeDelta: 0.033,
      };
    }
    return boundsRegion(STOPS_BOUNDS, 0.9);
  }, [org?.mapCenter, STOPS_BOUNDS]);

  const [region, setRegion] = useState<Region | null>(null);
  const [activeBusIds, setActiveBusIds] = useState<string[]>([]);

  const [studentUid, setStudentUid] = useState<string | null>(null);
  const [studentEmail, setStudentEmail] = useState<string | null>(null);
  const [childProfiles, setChildProfiles] = useState<ChildProfile[]>([]);
  const [selectedChild, setSelectedChild] = useState<ChildProfile | null>(null);
  const [showChildPicker, setShowChildPicker] = useState(false);
  // The stop a parent was requesting when the child picker opened — the
  // request carries on once they pick who it's for.
  const pendingChildRequestRef = useRef<RequestableStop | null>(null);
  // Backs the "Request pickup" and "Cancel request?" confirmations — a single
  // sheet-driven state instead of native Alert.alert, so confirms read the
  // same way as the rest of this screen's modals (PickupConfirmModal, the
  // child picker).
  const [confirmSheet, setConfirmSheet] = useState<
    { type: 'request'; entry: RequestableStop } | { type: 'cancelRequest' } | null
  >(null);

  const [request, setRequest] = useState<any>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [ownRequest, setOwnRequest] = useState<any>(null);
  const [dismissedRequestId, setDismissedRequestId] = useState<string | null>(null);
  const [showPickupConfirm, setShowPickupConfirm] = useState(false);

  const [ownRequestReady, setOwnRequestReady] = useState(false);

  const [routeCoords, setRouteCoords] = useState<{ latitude: number; longitude: number }[]>([]);
  const [eta, setEta] = useState<string | null>(null);
  const [driverId, setDriverId] = useState<string | null>(null);
  const [stopsBefore, setStopsBefore] = useState<number | null>(null);
  const [busRouteIds, setBusRouteIds] = useState<Record<string, string | null>>({});

  type RequestableStop = {
    key: string; // unique: stopId or stopId+routeId
    stop: typeof stops[0];
    routeId: string | null;
    routeName: string | null;
    position: number | null;
    totalStops: number | null;
  };

  // One entry per stop-route combination.
  // A stop on two routes expands into two list entries so the student picks the route explicitly.
  // Stops not assigned to any route appear once with no route metadata.
  const requestableStops = useMemo((): RequestableStop[] => {
    if (orgRoutes.length === 0) {
      return stops.map((stop) => ({
        key: stop.id,
        stop,
        routeId: null,
        routeName: null,
        position: null,
        totalStops: null,
      }));
    }

    const stopById = new Map(stops.map((s) => [s.id, s]));
    const entries: RequestableStop[] = [];

    for (const route of orgRoutes) {
      route.stopIds.forEach((stopId, idx) => {
        const stop = stopById.get(stopId);
        if (!stop) return;
        entries.push({
          key: `${stopId}::${route.id}`,
          stop,
          routeId: route.id,
          routeName: route.name,
          position: idx + 1,
          totalStops: route.stopIds.length,
        });
      });
    }

    // Stops on no route aren't requestable once the org has routes: drivers
    // only see their own route's stops, so nobody would serve the request
    // (e.g. a stop left behind when its route was deleted). Their pins are
    // hidden too — see getStopMarkerStyle.
    return entries;
  }, [orgRoutes, stops]);

  // Legacy lookup used by the active-ride bottom card (request already has routeId stamped).
  const routeStopMap = useMemo(() => {
    const map = new Map<string, { routeId: string; routeName: string; position: number; totalStops: number }>();
    for (const route of orgRoutes) {
      route.stopIds.forEach((stopId, idx) => {
        if (!map.has(stopId)) {
          map.set(stopId, { routeId: route.id, routeName: route.name, position: idx + 1, totalStops: route.stopIds.length });
        }
      });
    }
    return map;
  }, [orgRoutes]);

  // Pan to and select the stop referenced in a bus_arriving push notification.
  useEffect(() => {
    if (!focusStopId) return;
    if (prevFocusStopIdRef.current === focusStopId) return;
    if (stops.length === 0) return; // org not loaded yet — re-runs when stops arrive
    const targetStop = stops.find((s) => s.id === focusStopId);
    if (!targetStop) return;
    prevFocusStopIdRef.current = focusStopId;
    // Small delay so the map has time to mount (cold-start navigation)
    const timer = setTimeout(() => {
      mapRef.current?.animateToRegion(
        { latitude: targetStop.latitude, longitude: targetStop.longitude, latitudeDelta: 0.007, longitudeDelta: 0.007 },
        600,
      );
      // A stop on another route would be hidden by the filter — show all routes.
      if (stopStylesRef.current[focusStopId]?.visible === false) watchRoutes([]);
      const match = requestableStops.find((e) => e.stop.id === focusStopId);
      if (match) setSelectedStopKey(match.key);
      // Arriving from the Routes tab: show the stop's card with its Request button.
      setSelectedStopCardId(focusStopId);
    }, 800);
    return () => clearTimeout(timer);
  }, [focusStopId, stops, requestableStops]);

  const [busLocations, setBusLocations] = useState<{
    [id: string]: {
      latitude: number;
      longitude: number;
      heading: number;
      lastUpdated: Date;
      isFresh: boolean;
      secondsAgo: number;
      onBreak: boolean;
      occupancy: 'open' | 'filling' | 'full' | null;
      breakEndsAtMs: number | null;
    };
  }>({});

  // 10s tick while any bus is sharing, so a bus whose feed goes quiet is hidden
  // promptly and its "Updated Xs ago" label counts up. Bus snapshots already
  // re-render this often while buses are live, so this adds little.
  const [freshnessTick, setFreshnessTick] = useState(0);
  const hasActiveBuses = activeBusIds.length > 0;
  useEffect(() => {
    if (!hasActiveBuses) return;
    const id = setInterval(() => setFreshnessTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, [hasActiveBuses]);

  // Buses updated within FRESHNESS_WINDOW_SECONDS. Single source of truth for
  // the "N buses online" chip, the "No buses online" banner, the request gate
  // and which bus markers are drawn — activeBusIds still includes stale-but-
  // online buses (ride matching uses it), so it must not drive any of those.
  // freshnessTick keeps this decaying even when a dead GPS feed stops
  // producing snapshots.
  const freshBusIds = useMemo(
    () =>
      activeBusIds.filter((id) => {
        const b = busLocations[id];
        return !!b && (Date.now() - b.lastUpdated.getTime()) / 1000 < FRESHNESS_WINDOW_SECONDS;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeBusIds, busLocations, freshnessTick],
  );
  const freshBusCount = freshBusIds.length;
  const busOnline = freshBusCount > 0;
  // Never show a bus the rider can't request a stop from.
  const visibleBusIds = serviceIsOpen ? freshBusIds : [];
  // Buses that pass the "Now watching" filter. Filtered-out buses stay
  // mounted (hidden via opacity) — see the marker note in the map below.
  // The rider's own ride is never filtered out: its assigned driver, or
  // any bus on the route the request was made on. If the request has no
  // route, or no bus on it is online, the ride falls back to the closest bus
  // of any route (see resolvedDriverId) — so nothing is filtered then.
  const rideInProgress = !!request && request.id !== dismissedRequestId
    && ['pending', 'accepted', 'awaiting_confirmation'].includes(request.status);
  const rideRouteId: string | null = rideInProgress ? request?.routeId ?? null : null;
  const rideRouteHasBus = !!rideRouteId && visibleBusIds.some((id) => busRouteIds[id] === rideRouteId);
  const shownBusIds = visibleBusIds.filter((id) => isBusShown(
    busRouteIds[id],
    watchedRouteIds,
    rideInProgress && (id === driverId || !rideRouteHasBus || busRouteIds[id] === rideRouteId),
  ));

  // Bus marker slots for the map (see the bus marker note in the map below).
  // A bus keeps its slot while it's online; a freed slot is reused by the
  // next bus to come online; the list only grows, at the end.
  const busSlotsRef = useRef<(string | null)[]>([]);
  const busSlots = useMemo(() => {
    const live = visibleBusIds.filter((id) => !!busLocations[id]);
    const slots = busSlotsRef.current.map((id) => (id && live.includes(id) ? id : null));
    live.forEach((id) => {
      if (slots.includes(id)) return;
      const free = slots.indexOf(null);
      if (free >= 0) slots[free] = id;
      else slots.push(id);
    });
    busSlotsRef.current = slots;
    return slots;
  }, [visibleBusIds, busLocations]);

  const [showLocationList, setShowLocationList] = useState(false);
  const [selectedStopKey, setSelectedStopKey] = useState<string | null>(null);
  const [ttlCountdown, setTtlCountdown] = useState<string | null>(null);
  const [locationPermDenied, setLocationPermDenied] = useState(false);

  const [selectedBusId, setSelectedBusId] = useState<string | null>(null);
  const [selectedBusPopup, setSelectedBusPopup] = useState<BusPopup | null>(null);
  const [driverFirstNames, setDriverFirstNames] = useState<Record<string, string>>({});
  // The bus card pops in on tap and animates out on close. cardBusId is the
  // tapped bus, or the last one while its card animates out.
  // Opens once the search bar and tips above have faded out (MOTION.exitMs),
  // so the two never overlap half-visible in the same spot (read as a flicker).
  const busCard = usePresence(selectedBusId, { enterDelayMs: MOTION.exitMs });
  const cardBusId = busCard.value;
  // The bus last tapped, so a slow driver-name lookup can't land on another bus's card.
  const pressedBusIdRef = useRef<string | null>(null);

  const mapRef = useRef<MapView | null>(null);
  const regionRef = useRef<Region | null>(null);

  const notifiedRef = useRef(false);
  const prevRequestStatusRef = useRef<string | null>(null);
  const toastedRequestIds = useRef(new Set<string>());
  // Sticky doc selection: once we pick a doc, keep it until it disappears from results
  const lastActiveDocIdRef = useRef<string | null>(null);
  // Reference stability: skip setOwnRequest if id+status haven't changed
  const lastResolvedKeyRef = useRef<string | null>(null);
  const busRegions = useRef<{ [id: string]: AnimatedRegion }>({});
  const lastCoords = useRef<{ [id: string]: { latitude: number; longitude: number } }>({});
  const headings = useRef<{ [id: string]: number }>({});
  // Server timestamp of each bus's last position, to time the glide to the next one.
  const lastUpdateMs = useRef<{ [id: string]: number }>({});
  // Each bus's latest marker glide (0 after a jump), so a following camera
  // can move in step with it.
  const lastGlideMs = useRef<{ [id: string]: number }>({});
  // Buses whose heading came from real movement (not the 0° placeholder) —
  // only those headings are trusted to tell direction on shared roads.
  const headingKnown = useRef<Set<string>>(new Set());

  // Buses that overlap at the current zoom are shown as one icon with a
  // count badge (the group's "lead"); the others stay mounted but invisible.
  // Every bus stays at its true position, so nothing moves when zooming.
  const [busGroups, setBusGroups] = useState<BusGroups>({});
  const [groupChooser, setGroupChooser] = useState<string[] | null>(null);
  const updateBusGroups = (r?: { latitudeDelta: number; longitudeDelta: number } | null) => {
    const region = r ?? regionRef.current ?? INITIAL_REGION;
    const { width, height } = Dimensions.get('window');
    const next = groupOverlappingBuses(
      shownBusIds
        .map((id) => (busLocations[id] ? { id, latitude: busLocations[id].latitude, longitude: busLocations[id].longitude } : null))
        .filter((b): b is { id: string; latitude: number; longitude: number } => !!b),
      region,
      { width, height },
    );
    setBusGroups((prev) => {
      if (sameGroups(prev, next)) return prev;
      bumpBusTracks(); // badge and opacity changes need a marker redraw
      return next;
    });
  };
  const openGroupChooser = (members: string[]) => {
    setSelectedStopCardId(null);
    setShowLocationList(false);
    setGroupChooser(members);
    members.forEach((id) => { void getDriverFirstName(id); });
  };
  const fullRouteRef = useRef<{ latitude: number; longitude: number }[]>([]);
  const didInitialFitRef = useRef(false);

  const lastUserInteractionRef = useRef(0);
  const userInteractingRef = useRef(false);
  const lastProgrammaticMoveRef = useRef<number>(0);
  const expiryInFlightRef = useRef(false);
  const confirmInFlightRef = useRef(false);

  const [bottomCardHeight, setBottomCardHeight] = useState(0);

  const [cameraMode, setCameraMode] = useState<CameraMode>('followUser');


  const [forceBusTracks, setForceBusTracks] = useState(true);
  const forceTracksTimerRef = useRef<NodeJS.Timeout | null>(null);
  const bumpBusTracks = () => {
    setForceBusTracks(true);
    if (forceTracksTimerRef.current) clearTimeout(forceTracksTimerRef.current);
    forceTracksTimerRef.current = setTimeout(() => setForceBusTracks(false), 900);
  };

  // Stop name labels: only those that don't overlap at the current zoom.
  // Stop markers are snapshots (tracksViewChanges off), so a label change
  // needs a brief tracksViewChanges window to redraw — same trick as buses.
  const [visibleLabelIds, setVisibleLabelIds] = useState<Set<string>>(new Set());
  const [forceStopTracks, setForceStopTracks] = useState(true);
  const stopTracksTimerRef = useRef<NodeJS.Timeout | null>(null);
  const bumpStopTracks = () => {
    setForceStopTracks(true);
    if (stopTracksTimerRef.current) clearTimeout(stopTracksTimerRef.current);
    stopTracksTimerRef.current = setTimeout(() => setForceStopTracks(false), 600);
  };
  const updateStopLabels = (r: { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number }) => {
    const { width, height } = Dimensions.get('window');
    const priority = selectedStopCardId ? [selectedStopCardId] : [];
    const labelStops = stops.filter((s) => stopStyles[s.id]?.visible !== false);
    const next = pickVisibleStopLabels(labelStops, r, { width, height }, priority);
    setVisibleLabelIds((prev) => {
      if (sameIdSet(prev, next)) return prev;
      bumpStopTracks();
      return next;
    });
  };

  // Tapped stop: a small info card with routes, next bus, and Request.
  const [selectedStopCardId, setSelectedStopCardId] = useState<string | null>(null);
  useEffect(() => {
    updateBusGroups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busLocations, shownBusIds.join(',')]);
  // A bus changed route, or a route changed color: redraw bus snapshots.
  const busColorKey = useMemo(
    () => Object.entries(busRouteIds)
      .map(([id, routeId]) => `${id}:${orgRoutes.find((r) => r.id === routeId)?.color ?? ''}`)
      .join('|'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busRouteIds, org?.routes],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { bumpBusTracks(); }, [busColorKey, primaryColor]);
  // Close the chooser if its group breaks up (a bus drove off or went offline).
  useEffect(() => {
    if (groupChooser && groupChooser.filter((id) => shownBusIds.includes(id)).length < 2) setGroupChooser(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownBusIds.join(','), groupChooser]);
  // Same pop-in as the bus card, replayed for each new stop so switching
  // stops reads as a new card. Every way of closing it animates out.
  const stopCard = usePresence(selectedStopCardId && !selectedBusId ? selectedStopCardId : null, { replayOnChange: true, enterDelayMs: MOTION.exitMs });
  // Where the camera was before a stop tap zoomed in (see zoomToStop), so
  // dismissing the card can put it back. Cleared once the rider drags or
  // pinches the map, or taps a bus: then the camera stays where it is.
  const preStopZoomRef = useRef<{ region: Region; mode: CameraMode } | null>(null);
  const closeStopCard = () => {
    setSelectedStopCardId(null);
    const saved = preStopZoomRef.current;
    preStopZoomRef.current = null;
    if (!saved) return;
    if (saved.mode === 'followRide' && rideActive) {
      setCameraMode('followRide');
      fitActiveRide();
      return;
    }
    setCameraMode(saved.mode === 'followRide' ? 'free' : saved.mode);
    markProgrammaticMove();
    mapRef.current?.animateToRegion(saved.region, FOLLOW_RETARGET_MS);
  };
  // The card can also close without closeStopCard (a request, a route
  // switch): drop the saved view so it can't be restored later by mistake.
  useEffect(() => {
    if (!selectedStopCardId) preStopZoomRef.current = null;
  }, [selectedStopCardId]);
  useEffect(() => {
    const r = regionRef.current ?? region ?? INITIAL_REGION;
    if (r) updateStopLabels(r as any);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stops, selectedStopCardId, watchedKey]);
  useEffect(() => { bumpStopTracks(); }, [selectedStopCardId]);
  // Pin colors / route filter changed: redraw the stop marker snapshots.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { bumpStopTracks(); }, [stopStylesKey]);

  const markUserInteraction = () => {
    lastUserInteractionRef.current = Date.now();
    userInteractingRef.current = true;
  };
  const recentlyInteracted = (ms = 2000) => Date.now() - lastUserInteractionRef.current < ms;

  const markProgrammaticMove = () => {
    lastProgrammaticMoveRef.current = Date.now();
  };
  const isProgrammaticMove = () => Date.now() - lastProgrammaticMoveRef.current < 1200;

  // The card's details stay put while it animates out (see busCard);
  // handleBusPress replaces them for the next bus.
  const closeSelectedBus = () => {
    setSelectedBusId(null);
  };

  const formatLastSeen = (seconds: number) => {
    if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s ago`;
    if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
    return `${Math.round(seconds / 3600)}h ago`;
  };

  // ✅ NEW: ensure /publicUsers/{uid} exists for this signed-in user
  const ensurePublicUserProfile = async (uid: string, email: string | null) => {
    try {
      if (!orgId) return;
      // Prefer the name saved on the user's own profile (set at sign-up or in
      // Profile), then auth displayName, then email prefix. Never write a
      // placeholder: this doc is also a driver's public name once they're
      // promoted, and a "Student" written here would show on their bus.
      const userSnap = await getDoc(doc(db, 'orgs', orgId, 'users', uid)).catch(() => null);
      const profileName = (userSnap?.data() as any)?.displayName ?? null;
      const authName = auth.currentUser?.displayName ?? null;
      const emailPrefix = email?.split?.('@')?.[0] ?? null;
      const displayName = (profileName || authName || emailPrefix || '').trim();
      if (!displayName) return;

      await setDoc(
        doc(db, 'orgs', orgId, 'publicUsers', uid),
        {
          displayName,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    } catch (err) {
      // Don't block app if this fails; feed will fall back to uid/email
      console.error('Failed to ensure public user profile', err);
    }
  };

  // ✅ UPDATED: driver name lookup now uses /publicUsers because /users is private
  const getDriverFirstName = async (uid: string) => {
    if (!uid) return 'Driver';
    if (driverFirstNames[uid]) return driverFirstNames[uid];

    try {
      if (!orgId) return 'Driver';
      const snap = await getDoc(doc(db, 'orgs', orgId, 'publicUsers', uid));
      const data = (snap.data() as any) || {};
      // Older builds wrote a "Student" placeholder here when a user had no
      // name; treat it as missing so a promoted driver's bus doesn't say "Student".
      const rawName = typeof data?.displayName === 'string' ? data.displayName.trim() : '';
      const displayName = rawName && rawName !== 'Student' ? rawName : 'Driver';
      const firstName = displayName.split(' ')[0] || 'Driver';

      setDriverFirstNames((prev) => ({ ...prev, [uid]: firstName }));
      return firstName;
    } catch {
      return 'Driver';
    }
  };

  // Suppress the bottom card for a dismissed expired/completed request
  const visibleRequest = request && request.id === dismissedRequestId ? null : request;
  // The ride card springs up like a bottom sheet and keeps showing the ride
  // while it slides away (it used to flip to "No active stop" mid-slide).
  // Its animation also lifts the map buttons (buttonsLift).
  const rideCard = usePresence(visibleRequest, { enter: 'sheet' });
  const rideCardRequest = rideCard.value;
  // A ride's status line and badge ease in when the status changes.
  const rideStatusFade = useFadeOnChange(rideCardRequest?.status ?? null);
  const rideActive = !!visibleRequest && (
    visibleRequest.status === 'pending' ||
    visibleRequest.status === 'accepted' ||
    visibleRequest.status === 'awaiting_confirmation'
  );
  // The stop the rider is still waiting at (not once picked up). The bus
  // card times buses to it instead of to the rider (busEtaChipText).
  const waitingStop: { name: string; latitude: number; longitude: number } | null =
    visibleRequest && (visibleRequest.status === 'pending' || visibleRequest.status === 'accepted')
      ? visibleRequest.stop ?? null
      : null;
  const waitingStopRef = useRef(waitingStop);
  waitingStopRef.current = waitingStop;
  const waitingStopKey = waitingStop ? `${waitingStop.latitude},${waitingStop.longitude}` : null;

  // "N buses here" and the stop list animate in and out like the cards.
  const chooser = usePresence(groupChooser && !selectedBusId ? groupChooser : null);
  const stopList = usePresence(!rideActive && showLocationList && !selectedBusId, { enter: 'fade' });
  // Top-of-map controls fade out when a card or ride takes over, and back in.
  const searchBar = usePresence(
    (role !== 'parent' || childProfiles.length > 0) && !rideActive && !selectedBusId && !selectedStopCardId,
    { enter: 'fade' },
  );
  const parentCta = usePresence(role === 'parent' && childProfiles.length === 0 && !rideActive && !selectedBusId, { enter: 'fade' });
  const mapFocused = useIsFocused();
  const tour = useRoleTour();
  const childPill = usePresence(role === 'parent' && selectedChild && !rideActive && !selectedBusId ? selectedChild : null, { enter: 'fade' });
  const mapTips = usePresence(!rideActive && !showLocationList && !selectedBusId && !selectedStopCardId, { enter: 'fade' });

  const resolvedDriverId = useMemo(() => {
    if (!request?.stop) return driverId;

    // If a specific driver was assigned and is still visible, keep them.
    if (driverId && (busLocations[driverId] || lastCoords.current[driverId])) {
      return driverId;
    }

    // Closest bus on the request's route, then any bus — and within each,
    // a bus that is still updating before a stale one (see rideBus.ts).
    return pickRideBusId({
      busIds: activeBusIds,
      freshBusIds,
      locate: (id) => busLocations[id] || lastCoords.current[id],
      busRouteIds,
      requestRouteId: request?.routeId ?? null,
      stop: request.stop,
    });
  }, [activeBusIds, freshBusIds, busLocations, busRouteIds, driverId, request?.routeId, request?.stop]);

  // ✅ NEW: for "hide only destination stop marker while active"
  const destinationStopId = request?.stop?.id ?? request?.stopId ?? null;
  // Where the always-mounted ride pin and ETA line sit while there's no ride
  // (hidden): the ride's stop, else any fixed point on the map.
  const idleRidePoint = {
    latitude: request?.stop?.latitude ?? stops[0]?.latitude ?? INITIAL_REGION.latitude,
    longitude: request?.stop?.longitude ?? stops[0]?.longitude ?? INITIAL_REGION.longitude,
  };
  const rideLineCoords = routeCoords.length > 0 ? routeCoords : [idleRidePoint, idleRidePoint];
  // The destination stop is hidden (not unmounted) during a ride; redraw the
  // stop snapshots when that changes so its label comes back afterwards.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { bumpStopTracks(); }, [rideActive, destinationStopId]);

  // A bus marker's badges: the ETA over the rider's own bus during a ride,
  // and "Updated Xs ago" once its updates run late ("On Break" is loc.onBreak).
  const busBadges = (id: string, loc: { onBreak: boolean; lastUpdated: Date }) => {
    const updateAgeSeconds = (Date.now() - loc.lastUpdated.getTime()) / 1000;
    return {
      updateAgeSeconds,
      showLateLabel: !loc.onBreak && updateAgeSeconds >= LATE_UPDATE_LABEL_SECONDS,
      rideEtaText: rideActive && id === resolvedDriverId && !loc.onBreak && eta ? eta : null,
    };
  };
  // Bus markers are snapshots like stop pins: when a badge appears, hides or
  // changes text, a short tracksViewChanges window redraws it. They used to
  // track for as long as any badge showed — a whole ride, a whole break —
  // which re-rasterizes the SVG bus continuously (every 40 ms on the UI
  // thread on Android) while the rider is watching their bus.
  const busBadgeKey = busSlots
    .map((id) => {
      const loc = id ? busLocations[id] : undefined;
      if (!id || !loc) return '';
      const { updateAgeSeconds, showLateLabel, rideEtaText } = busBadges(id, loc);
      return `${loc.onBreak ? 'break' : ''}:${rideEtaText ?? ''}:${showLateLabel ? formatLastSeen(updateAgeSeconds) : ''}`;
    })
    .join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { bumpBusTracks(); }, [busBadgeKey]);

  const userLocRef = useRef<{ latitude: number; longitude: number } | null>(null);
  // Serializes handleRequest so two rapid taps (different stops before the
  // first write commits) can't both pass the "no existing request" check.
  const isRequestingStopRef = useRef(false);

  // Map padding so "fit" respects the bottom card
  const mapBottomPadding = insets.bottom + (request ? bottomCardHeight : 0) + 18;
  const mapPadding = useMemo(
    () => ({
      top: insets.top + 12,
      right: 18,
      bottom: mapBottomPadding,
      // Google draws its logo at the bottom-left padding edge; keep it right
      // of the round buttons (fabWrapBottomLeft: left 14 + fab 44) so it stays
      // visible, as the Maps terms require.
      left: 66,
    }),
    [insets.top, mapBottomPadding],
  );

  const centerOnUser = async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setLocationPermDenied(true);
        return;
      }
      setLocationPermDenied(false);
      const loc = await Location.getCurrentPositionAsync({});
      userLocRef.current = { latitude: loc.coords.latitude, longitude: loc.coords.longitude };

      markProgrammaticMove();
      setCameraMode('followUser');
      mapRef.current?.animateToRegion(
        {
          latitude: loc.coords.latitude,
          longitude: loc.coords.longitude,
          latitudeDelta: 0.01,
          longitudeDelta: 0.01,
        },
        600,
      );
    } catch (e) {
      console.error('centerOnUser error', e);
    }
  };

  const fitToPoints = (
    points: { latitude: number; longitude: number }[],
    mode: CameraMode = 'overview',
    minDelta = 0.01,
    durationMs = FOLLOW_RETARGET_MS,
  ) => {
    if (!points.length) return;
    const lats = points.map((p) => p.latitude);
    const lngs = points.map((p) => p.longitude);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLng = Math.min(...lngs);
    const maxLng = Math.max(...lngs);
    const latDelta = Math.max((maxLat - minLat) * 1.6, minDelta);
    const lngDelta = Math.max((maxLng - minLng) * 1.6, minDelta);
    markProgrammaticMove();
    setCameraMode(mode);
    mapRef.current?.animateToRegion(
      {
        latitude: (minLat + maxLat) / 2,
        longitude: (minLng + maxLng) / 2,
        latitudeDelta: latDelta,
        longitudeDelta: lngDelta,
      },
      durationMs,
    );
  };

  // Fit all campus stops
  const fitStops = () => {
    const points = stops.map((s) => ({ latitude: s.latitude, longitude: s.longitude }));
    fitToPoints(points, 'followUser', 0.01);
  };

  // Tighter once the bus is close (the driver's app stamps approachingAt).
  const rideFitMinDelta = () => ((request as any)?.approachingAt ? 0.004 : 0.012);

  const fitActiveRide = (durationMs = FOLLOW_RETARGET_MS) => {
    if (!request || !request.stop) return;

    const points: { latitude: number; longitude: number }[] = [
      { latitude: request.stop.latitude, longitude: request.stop.longitude },
    ];

    const busId = resolvedDriverId;
    if (busId) {
      const d = busLocations[busId] || lastCoords.current[busId];
      if (d) points.push({ latitude: d.latitude, longitude: d.longitude });
    }

    if (points.length < 2) return;

    fitToPoints(points, 'followRide', rideFitMinDelta(), durationMs);
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setStudentUid(u?.uid ?? null);
      setStudentEmail(u?.email ?? null);

      // ✅ Ensure public profile exists for this user
      if (u?.uid) {
        void ensurePublicUserProfile(u.uid, u.email ?? null);
      }

      setOwnRequestReady(false);
      setOwnRequest(null);
      setRequest(null);
      setRequestId(null);
      setRouteCoords([]);
      fullRouteRef.current = [];
      setEta(null);
      setStopsBefore(null);
      setDriverId(null);
      notifiedRef.current = false;
      closeSelectedBus();
    });
    return () => unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (role !== 'parent' || !studentUid || !orgId) {
      setChildProfiles([]);
      return;
    }
    const load = () => {
      loadChildProfiles(orgId, studentUid)
        .then((profiles) => {
          setChildProfiles(profiles);
          // A child removed in My Children (or removed and re-added to fix a
          // typo) must not stay selected — the driver sees this name.
          setSelectedChild((prev) => reconcileSelectedChild(prev, profiles));
        })
        .catch(() => setChildProfiles([]));
    };
    load();
    // Re-load whenever the screen regains focus (e.g. navigating back from ParentChildLink).
    // MapScreen stays mounted in the tab while stack screens are pushed on top, so the
    // initial load doesn't re-run — the focus listener fills that gap.
    return navigation.addListener('focus', load);
  }, [role, studentUid, orgId, navigation]);

  useEffect(() => {
    let mounted = true;
    let unsubBus: (() => void) | undefined;
    let locationSub: Location.LocationSubscription | null = null;
    let watchStarting = false;

    const startLocationWatch = async () => {
      if (locationSub || watchStarting) return;
      watchStarting = true;
      try {
        const sub = await Location.watchPositionAsync(
          // Riders only need ~stop-radius accuracy for the proximity check —
          // Balanced is a large battery saving over BestForNavigation here.
          { accuracy: Location.Accuracy.Balanced },
          (pos) => {
            // Only store readings with acceptable accuracy to prevent a bad initial
            // fix from falsely triggering the "outside service area" boundary check.
            const acc = pos.coords.accuracy;
            if (acc !== null && acc > 100) return;
            userLocRef.current = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
          },
        );
        if (!mounted) { sub.remove(); return; }
        locationSub = sub;
      } finally {
        watchStarting = false;
      }
    };

    // The rider may change location access in Settings while the app is in
    // the background. Re-read it on return so the banner and the location
    // watch match what's allowed now.
    const appStateSub = AppState.addEventListener('change', (next) => {
      if (next !== 'active') return;
      Location.getForegroundPermissionsAsync()
        .then(({ status }) => {
          if (!mounted) return;
          if (status === 'granted') {
            setLocationPermDenied(false);
            startLocationWatch().catch(() => {});
          } else {
            setLocationPermDenied(true);
          }
        })
        .catch(() => {});
    });

    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (!mounted) return;
      const granted = status === 'granted';

      // The initial view doesn't need the rider's location, so set it before
      // the permission check. Otherwise a denied permission leaves `region`
      // null and the screen stuck on its loading spinner.
      if (!didInitialFitRef.current) {
        didInitialFitRef.current = true;
        setRegion(INITIAL_REGION);
        markProgrammaticMove();

        setTimeout(() => {
          const points = stops.map((s) => ({ latitude: s.latitude, longitude: s.longitude }));
          if (points.length) fitToPoints(points, granted ? 'followUser' : 'overview', 0.01);
        }, 10);
      }

      if (!granted) {
        setLocationPermDenied(true);
        return;
      }
      setLocationPermDenied(false);
      await startLocationWatch();
    })();

    // Stall watchdog: drivers write every few seconds, so a feed that showed
    // live buses and then goes silent means the Firestore connection hung
    // (it can, without erroring). Restart it once per silence. A listener
    // that errors is re-attached instead of staying dead. See
    // src/utils/firestoreReconnect.ts.
    let lastBusSnapshotMs: number | null = null;
    let expectingBusUpdates = false;
    let stallRestartDone = false;
    let resubscribeTimer: ReturnType<typeof setTimeout> | null = null;
    const stallTimer = setInterval(() => {
      if (stallRestartDone || AppState.currentState !== 'active') return;
      if (isFeedStalled(lastBusSnapshotMs, expectingBusUpdates, Date.now())) {
        stallRestartDone = true;
        firestoreReconnector.restart('rider bus feed went silent').catch(() => {});
      }
    }, 10_000);

    const subscribeBuses = () => {
    unsubBus = onSnapshot(
      orgCol('buses'),
      (snapshot) => {
        if (snapshot.metadata.hasPendingWrites) return;

        const toDateSafe = (v: any): Date | null => {
          if (!v) return null;

          if (typeof v?.toDate === 'function') {
            const d = v.toDate();
            return d instanceof Date && !isNaN(d.getTime()) ? d : null;
          }
          if (typeof v === 'number') {
            const d = new Date(v);
            return !isNaN(d.getTime()) ? d : null;
          }
          if (typeof v === 'string') {
            const d = new Date(v);
            return !isNaN(d.getTime()) ? d : null;
          }
          return null;
        };

        const buses = snapshot.docs
          .map((docSnap) => {
            const data: any = docSnap.data();

            const latitude =
              typeof data.latitude === 'number'
                ? data.latitude
                : typeof data.lat === 'number'
                ? data.lat
                : typeof data?.coords?.latitude === 'number'
                ? data.coords.latitude
                : null;

            const longitude =
              typeof data.longitude === 'number'
                ? data.longitude
                : typeof data.lng === 'number'
                ? data.lng
                : typeof data?.coords?.longitude === 'number'
                ? data.coords.longitude
                : null;

            if (latitude == null || longitude == null) return null;

            const online =
              data?.online === true ||
              data?.isOnline === true ||
              data?.sharing === true ||
              data?.isSharing === true;

            if (!online) return null;

            const timestamp =
              toDateSafe(data?.updatedAt) ||
              toDateSafe(data?.lastSeen) ||
              toDateSafe(data?.lastUpdated) ||
              toDateSafe(data?.timestamp) ||
              toDateSafe(data?.sentAt) ||
              null;

            if (!timestamp) return null;

            return {
              id: docSnap.id,
              latitude,
              longitude,
              timestamp,
              online,
              routeId: typeof data.routeId === 'string' ? data.routeId : null,
              onBreak: data?.onBreak === true,
              breakEndsAtMs: data?.onBreak === true ? (toDateSafe(data?.breakEndsAt)?.getTime() ?? null) : null,
              occupancy: data?.occupancy === 'open' || data?.occupancy === 'filling' || data?.occupancy === 'full'
                ? data.occupancy
                : null,
            };
          })
          .filter(Boolean)
          .map((bus: any) => {
            const secondsAgo = (Date.now() - bus.timestamp.getTime()) / 1000;
            return { ...bus, secondsAgo };
          });

        const visibleBuses = buses; // all online buses; opacity reflects freshness

        lastBusSnapshotMs = Date.now();
        stallRestartDone = false;
        expectingBusUpdates = buses.some((b: any) => b.secondsAgo < FRESHNESS_WINDOW_SECONDS);

        const newLocations: {
          [id: string]: {
            latitude: number;
            longitude: number;
            heading: number;
            lastUpdated: Date;
            isFresh: boolean;
            secondsAgo: number;
            onBreak: boolean;
            occupancy: 'open' | 'filling' | 'full' | null;
            breakEndsAtMs: number | null;
          };
        } = {};

        // Track whether any bus's drawn icon changed (a bus came or went, or
        // its heading moved to a new drawnHeading step), so we only bump marker
        // tracks when the snapshot needs redrawing. A position change alone
        // doesn't: the coordinate is set natively without a redraw. With
        // several buses writing every few seconds, bumping on every move kept
        // forceBusTracks=true most of the time (re-rasterizing every bus every
        // 40 ms on Android).
        let anyBusMoved = visibleBuses.length !== Object.keys(lastCoords.current).length;

        visibleBuses.forEach((bus: any) => {
          const { id, secondsAgo, timestamp } = bus;
          // Pull the fix onto the route's road when it's close (GPS drift
          // onto lawns/buildings); a bus far off the path is left alone.
          const path = bus.routeId ? routePathsRef.current[bus.routeId] : undefined;
          const { latitude, longitude } = path
            ? snapToPath({ latitude: bus.latitude, longitude: bus.longitude }, path)
            : bus;

          const prev = lastCoords.current[id];
          const positionChanged = !prev || prev.latitude !== latitude || prev.longitude !== longitude;
          if (!prev) anyBusMoved = true;
          const updateMs = timestamp.getTime();
          // Catching up after a long gap (app was backgrounded): jump instead
          // of gliding a straight line across campus — see shouldJumpToPosition.
          const jump = positionChanged
            && shouldJumpToPosition(lastUpdateMs.current[id] ?? null, updateMs, prev ?? null, { latitude, longitude });
          // Parked buses keep their heading (they used to snap to north), and
          // turns are eased over a couple of updates instead of snapping.
          // After a jump, the direction between the two far-apart fixes says
          // nothing about which way the bus faces now: keep the old heading
          // and stop trusting it until the next real movement.
          const prevHeading = headings.current[id] ?? null;
          const computed = jump ? prevHeading : nextHeading(prevHeading, prev ?? null, { latitude, longitude });
          if (jump) headingKnown.current.delete(id);
          else if (computed !== null) headingKnown.current.add(id);
          const heading = computed ?? 0;
          if (!anyBusMoved && prev && drawnHeading(heading) !== drawnHeading(prevHeading ?? 0)) anyBusMoved = true;
          headings.current[id] = heading;

          // Glide over the real time since this bus's last update so it
          // arrives as the next one lands, instead of moving then pausing.
          const glideMs = glideDurationMs(lastUpdateMs.current[id] ?? null, updateMs);
          if (positionChanged) lastUpdateMs.current[id] = updateMs;
          if (positionChanged) lastGlideMs.current[id] = jump ? 0 : glideMs;

          lastCoords.current[id] = { latitude, longitude };
          newLocations[id] = {
            latitude,
            longitude,
            heading: headings.current[id],
            lastUpdated: timestamp,
            isFresh: secondsAgo < FRESHNESS_WINDOW_SECONDS,
            secondsAgo,
            onBreak: (bus as any).onBreak === true,
            occupancy: (bus as any).occupancy ?? null,
            breakEndsAtMs: (bus as any).breakEndsAtMs ?? null,
          };

          if (!busRegions.current[id]) {
            busRegions.current[id] = new AnimatedRegion({
              latitude,
              longitude,
              latitudeDelta: 0,
              longitudeDelta: 0,
            });
          } else if (jump) {
            busRegions.current[id].stopAnimation(() => {});
            busRegions.current[id].setValue({ latitude, longitude, latitudeDelta: 0, longitudeDelta: 0 });
          } else if (positionChanged) {
            // Only re-aim when this bus moved — other buses' updates also
            // fire this snapshot and must not restart its glide.
            busRegions.current[id].stopAnimation(() => {});
            busRegions.current[id]
              .timing({
                latitude,
                longitude,
                duration: glideMs,
                easing: Easing.linear,
                useNativeDriver: false,
              } as any)
              .start();
          }
        });


        // Only call setBusLocations when something actually changed — avoids
        // re-rendering all bus markers on every snapshot even for unchanged buses.
        setBusLocations((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(newLocations);
          if (prevKeys.length !== nextKeys.length) return newLocations;
          for (const id of nextKeys) {
            const p = prev[id];
            const n = newLocations[id];
            if (!p || p.latitude !== n.latitude || p.longitude !== n.longitude ||
                p.isFresh !== n.isFresh || p.onBreak !== n.onBreak ||
                p.occupancy !== n.occupancy || p.breakEndsAtMs !== n.breakEndsAtMs) return newLocations;
          }
          return prev; // nothing changed — keep same reference
        });

        const newRouteIds: Record<string, string | null> = {};
        visibleBuses.forEach((bus: any) => { newRouteIds[bus.id] = bus.routeId ?? null; });
        setBusRouteIds((prev) => {
          const prevKeys = Object.keys(prev);
          const nextKeys = Object.keys(newRouteIds);
          if (prevKeys.length !== nextKeys.length) return newRouteIds;
          for (const id of nextKeys) {
            if (prev[id] !== newRouteIds[id]) return newRouteIds;
          }
          return prev;
        });

        const recentIds = visibleBuses.map((b: any) => b.id);
        // Apply same reference-stability pattern as setBusLocations/setBusRouteIds.
        setActiveBusIds((prev) => {
          if (prev.length === recentIds.length && prev.every((id, i) => id === recentIds[i])) return prev;
          return recentIds;
        });

        if (anyBusMoved) bumpBusTracks();

        Object.keys(busRegions.current).forEach((key) => {
          if (!recentIds.includes(key)) delete busRegions.current[key];
        });
        Object.keys(lastCoords.current).forEach((key) => {
          if (!recentIds.includes(key)) delete lastCoords.current[key];
        });

        Object.keys(headings.current).forEach((key) => {
          if (!recentIds.includes(key)) delete headings.current[key];
        });
        headingKnown.current.forEach((key) => {
          if (!recentIds.includes(key)) headingKnown.current.delete(key);
        });
        Object.keys(lastUpdateMs.current).forEach((key) => {
          if (!recentIds.includes(key)) delete lastUpdateMs.current[key];
        });
      },
      (err) => {
        console.error('buses snapshot error', {
          code: (err as any)?.code,
          message: (err as any)?.message,
        });
        // An errored listener is dead for good — attach a new one shortly.
        if (mounted) resubscribeTimer = setTimeout(() => { if (mounted && !busFeedPauser.isPaused()) subscribeBuses(); }, 5_000);
      },
    );
    };
    subscribeBuses();

    // Detach the org-wide buses listener while the app sits in the
    // background (Android keeps it running, billing a read per bus write for
    // a map nobody sees) and re-attach on return. See backgroundPause.ts.
    const busFeedPauser = createBackgroundPauser({
      pause: () => {
        if (resubscribeTimer) { clearTimeout(resubscribeTimer); resubscribeTimer = null; }
        if (unsubBus) { unsubBus(); unsubBus = undefined; }
        // Silence while paused isn't a stall: wait for the first new snapshot.
        lastBusSnapshotMs = null;
        expectingBusUpdates = false;
      },
      resume: () => {
        if (mounted) subscribeBuses();
      },
    });
    const busFeedAppStateSub = AppState.addEventListener('change', busFeedPauser.onAppStateChange);

    return () => {
      mounted = false;
      clearInterval(stallTimer);
      if (resubscribeTimer) clearTimeout(resubscribeTimer);
      busFeedAppStateSub.remove();
      busFeedPauser.dispose();
      if (unsubBus) unsubBus();
      if (locationSub) locationSub.remove();
      appStateSub.remove();
      if (forceTracksTimerRef.current) clearTimeout(forceTracksTimerRef.current);
    };
    // Keyed on the org only. The one-time initial fit reads the latest region
    // and stops itself (didInitialFitRef), so layout values like the ride
    // card's height must not be deps — each change tore down and re-created
    // the org-wide buses listener and the GPS watch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId]);

  useEffect(() => {
    setOwnRequestReady(false);
    lastActiveDocIdRef.current = null;
    lastResolvedKeyRef.current = null;

    // Parents request under their own uid (childName is metadata on the doc)
    const watchUid = studentUid;

    if (!watchUid) {
      setOwnRequest(null);
      setOwnRequestReady(true);
      return;
    }

    let activeRequest: any = null;
    let expiredRequest: any = null;
    let activeReady = false;
    let expiredReady = false;

    let isReady = false; // tracks whether we've fired setOwnRequestReady(true) yet this mount

    const reconcileOwnRequest = () => {
      if (!activeReady || !expiredReady) return;
      const resolved = activeRequest || expiredRequest || null;
      // Reference stability: only update state when the doc ID or status actually changes.
      // Firestore fires snapshots on metadata changes (hasPendingWrites, etc.) with identical
      // data, which would otherwise cause a render cascade every write cycle.
      const newKey = resolved ? `${resolved.id}:${resolved.status}:${resolved.driverUid ?? resolved.driverId ?? ''}` : null;
      if (newKey === lastResolvedKeyRef.current && isReady) return;
      lastResolvedKeyRef.current = newKey;
      isReady = true;
      setOwnRequest(resolved);
      setOwnRequestReady(true);
    };

    const qActive = query(
      orgCol('stopRequests'),
      where('studentUid', '==', watchUid),
      where('status', 'in', ['pending', 'accepted', 'awaiting_confirmation']),
      orderBy('createdAt', 'desc'),
      limit(5),
    );

    const qExpiredCancelled = query(
      orgCol('stopRequests'),
      where('studentUid', '==', watchUid),
      where('cancelledReason', 'in', ['ttl_expired_15m', 'driver_offline', 'driver_on_break', 'no_buses_online']),
      orderBy('cancelledAt', 'desc'),
      limit(1),
    );

    // Priority: awaiting_confirmation > accepted > pending (most actionable first)
    const STATUS_PRIORITY: Record<string, number> = { awaiting_confirmation: 0, accepted: 1, pending: 2 };

    const unsubActive = onSnapshot(
      qActive,
      (snap) => {
        activeReady = true;
        if (snap.empty) {
          activeRequest = null;
          lastActiveDocIdRef.current = null;
        } else {
          const docs = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
          docs.sort((a, b) => {
            const statusDiff = (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9);
            if (statusDiff !== 0) return statusDiff;
            return a.id < b.id ? -1 : 1;
          });
          // Sticky selection: keep showing the same doc as long as it's still in results.
          // This prevents flickering when Firestore transiently returns different subsets
          // (e.g., only one of two awaiting_confirmation docs on a given snapshot).
          const stickyDoc = docs.find(d => d.id === lastActiveDocIdRef.current);
          activeRequest = stickyDoc ?? docs[0];
          lastActiveDocIdRef.current = activeRequest.id;
        }
        reconcileOwnRequest();
      },
      (err) => {
        activeReady = true;
        console.error('own active stopRequests snapshot error', err);
        reconcileOwnRequest();
      },
    );

    const unsubExpired = onSnapshot(
      qExpiredCancelled,
      (snap) => {
        expiredReady = true;
        expiredRequest = snap.empty ? null : { id: snap.docs[0].id, ...(snap.docs[0].data() as any) };
        reconcileOwnRequest();
      },
      (err) => {
        expiredReady = true;
        console.error('own expired stopRequests snapshot error', err);
        reconcileOwnRequest();
      },
    );

    return () => {
      unsubActive();
      unsubExpired();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studentUid, role]);

  useEffect(() => {
    if (!ownRequestReady) return;

    if (ownRequest) {
      const prev = prevRequestStatusRef.current;
      const next = ownRequest.status;

      if (next === 'cancelled' && ownRequest.id && !toastedRequestIds.current.has(ownRequest.id)) {
        const cancelledAtMs = ownRequest.cancelledAt?.toMillis?.() ?? 0;
        const isRecent = Date.now() - cancelledAtMs < 60_000;
        if (isRecent) {
          const reason = ownRequest.cancelledReason;
          if (reason === 'driver_offline') {
            showToast('Your driver went offline. Your request was cancelled.', 'error');
          } else if (reason === 'driver_on_break') {
            showToast('Your driver is on a break. Your request was cancelled.', 'error');
          } else if (reason === 'no_buses_online') {
            showToast('No buses are online — service has ended for now.', 'error');
          }
        }
        toastedRequestIds.current.add(ownRequest.id);
      }

      prevRequestStatusRef.current = next;
      setRequest(ownRequest);
      setRequestId(ownRequest.id);
      setDriverId(ownRequest.driverUid || ownRequest.driverId || null);
      if (next !== 'accepted' && next !== 'pending') {
        setRouteCoords([]);
        fullRouteRef.current = [];
        setEta(null);
        setStopsBefore(null);
      }
      closeSelectedBus();
      return;
    }

    prevRequestStatusRef.current = null;
    setRequest(null);
    setRequestId(null);
    setRouteCoords([]);
    fullRouteRef.current = [];
    setEta(null);
    setStopsBefore(null);
    setDriverId(null);
    notifiedRef.current = false;

    closeSelectedBus();
    setShowLocationList(false);
  }, [ownRequest, ownRequestReady]);

  const fetchRoute = async () => {
    if (!request || !resolvedDriverId || !request.stop) {
      setRouteCoords([]);
      setEta(null);
      setStopsBefore(null);
      return;
    }

    const assigned = busLocations[resolvedDriverId] || lastCoords.current[resolvedDriverId];
    if (!assigned) {
      setRouteCoords([]);
      setEta(null);
      setStopsBefore(null);
      return;
    }

    if (request.status !== 'accepted' && request.status !== 'pending') {
      setRouteCoords([]);
      setEta(null);
      setStopsBefore(null);
      return;
    }

    try {
      const mark: DirectionsFetchMark = {
        key: `${requestId}|${resolvedDriverId}`,
        atMs: Date.now(),
        from: { latitude: assigned.latitude, longitude: assigned.longitude },
        gotRoute: false,
      };
      lastRouteFetchRef.current = mark;
      const { coords, eta: etaText } = await fetchDirections(assigned, request.stop);
      mark.gotRoute = coords.length > 0;
      fullRouteRef.current = coords;
      setRouteCoords(coords);
      setEta(etaText);

      // Use the route the student requested on (stored in request.routeId).
      // Falls back to the flat stops array if no route is configured.
      const requestRoute = orgRoutes.find((r) => r.id === (request.routeId ?? null)) ?? null;
      const orderedStops = requestRoute
        ? requestRoute.stopIds
            .map((id) => stops.find((s) => s.id === id))
            .filter((s): s is typeof stops[0] => s !== undefined)
        : stops;

      const getNearestStopIndex = (lat: number, lon: number) => {
        let nearestIdx = 0;
        let minDist = Number.MAX_VALUE;
        orderedStops.forEach((stop, idx) => {
          const d = getDistanceInMeters(lat, lon, stop.latitude, stop.longitude);
          if (d < minDist) {
            minDist = d;
            nearestIdx = idx;
          }
        });
        return nearestIdx;
      };

      const busStopIdx = getNearestStopIndex(assigned.latitude, assigned.longitude);
      const requestedStopIdx = orderedStops.findIndex((stop) => stop.id === request.stop.id);

      if (requestedStopIdx < 0) {
        setStopsBefore(null);
      } else {
        const rawDiff = (requestedStopIdx - busStopIdx + orderedStops.length) % orderedStops.length;
        setStopsBefore(Math.max(0, rawDiff - 1));
      }
    } catch (error) {
      console.error('Failed to fetch route:', error);
      setRouteCoords([]);
      setEta(null);
      setStopsBefore(null);
    }
  };

  const fetchTimeout = useRef<NodeJS.Timeout | null>(null);
  const lastRouteFetchRef = useRef<DirectionsFetchMark | null>(null);
  const driverOnline = useMemo(
    () => activeBusIds.includes(resolvedDriverId || ''),
    [activeBusIds, resolvedDriverId],
  );

  useEffect(() => {
    if (!resolvedDriverId) return;
    if (!request || (request.status !== 'accepted' && request.status !== 'pending')) return;
    if (!driverOnline) return;

    if (fetchTimeout.current) clearTimeout(fetchTimeout.current);

    const busLoc = busLocations[resolvedDriverId] || lastCoords.current[resolvedDriverId];
    if (!busLoc) return;

    const full = fullRouteRef.current;
    // This effect runs on every bus's position update (~every 4 s per bus);
    // the directions request is throttled (see directionsRefresh.ts) while
    // the trim below keeps the route line following the bus in between.
    const mayFetch = shouldRefreshDirections(
      lastRouteFetchRef.current,
      `${requestId}|${resolvedDriverId}`,
      busLoc,
      Date.now(),
    );

    if (!full || full.length === 0) {
      if (!mayFetch) return;
      fetchTimeout.current = setTimeout(() => {
        fetchRoute();
      }, 250);

      return () => {
        if (fetchTimeout.current) clearTimeout(fetchTimeout.current);
      };
    }

    let furthestIdx = -1;
    for (let idx = 0; idx < full.length; idx++) {
      const p = full[idx];
      const d = getDistanceInMeters(busLoc.latitude, busLoc.longitude, p.latitude, p.longitude);

      if (d <= 40) {
        furthestIdx = idx;
      } else if (furthestIdx >= 0) {
        break;
      }
    }

    if (furthestIdx >= 0) {
      const trimmed = full.slice(furthestIdx);
      setRouteCoords((prev) => {
        if (prev.length === trimmed.length) return prev;
        return trimmed;
      });
    }

    if (!mayFetch) return;
    fetchTimeout.current = setTimeout(() => {
      fetchRoute();
    }, 1200);

    return () => {
      if (fetchTimeout.current) clearTimeout(fetchTimeout.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedDriverId, request?.status, driverOnline, busLocations[resolvedDriverId ?? '']]);

  useEffect(() => {
    if (!rideActive) return;
    if (cameraMode !== 'followRide' || recentlyInteracted(2500)) return;
    fitActiveRide();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.status, driverId, bottomCardHeight]);

  // Follow the bus from the moment a ride is requested (or the app reopens
  // on one). Once per ride: if the rider then moves the map, it stays put
  // until they tap Fit.
  const followedRideIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!rideActive || !requestId || followedRideIdRef.current === requestId) return;
    followedRideIdRef.current = requestId;
    setCameraMode('followRide');
  }, [rideActive, requestId]);

  // Closing the bus card stops following that bus — and goes back to the
  // ride, if there is one.
  useEffect(() => {
    if (selectedBusId) return;
    setCameraMode((mode) => cameraModeAfterBusCardClosed(mode, rideActive));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBusId]);

  // Keep the followed bus in view as it moves: a tapped bus stays centered
  // (at the rider's zoom), a ride keeps its bus and stop in frame. The camera
  // moves over the marker's glide, so the bus stays steady on screen.
  const followTarget = cameraFollowTarget({
    mode: cameraMode,
    selectedBusId,
    rideActive,
    rideBusId: resolvedDriverId,
  });
  const followedBusLoc = followTarget ? busLocations[followTarget.busId] : undefined;
  const lastFollowRef = useRef<{ target: string; latitude: number; longitude: number } | null>(null);
  useEffect(() => {
    // Forget the last target when following stops, so picking it up again
    // (Fit, closing the bus card) reframes quickly instead of over a glide.
    if (!followTarget) { lastFollowRef.current = null; return; }
    if (!followedBusLoc) return;
    const target = `${followTarget.kind}:${followTarget.busId}`;
    const prev = lastFollowRef.current;
    const retarget = prev?.target !== target;
    if (!retarget && prev.latitude === followedBusLoc.latitude && prev.longitude === followedBusLoc.longitude) return;
    lastFollowRef.current = { target, latitude: followedBusLoc.latitude, longitude: followedBusLoc.longitude };
    // A tapped bus is framed by handleBusPress; only its later moves land here.
    if (retarget && followTarget.kind === 'bus') return;
    // Don't fight a rider mid-gesture; the next update catches up.
    if (recentlyInteracted(2500)) return;

    const durationMs = retarget ? FOLLOW_RETARGET_MS : followAnimationMs(lastGlideMs.current[followTarget.busId]);
    if (followTarget.kind === 'ride') {
      fitActiveRide(durationMs);
      return;
    }
    markProgrammaticMove();
    mapRef.current?.animateCamera(
      { center: { latitude: followedBusLoc.latitude, longitude: followedBusLoc.longitude } },
      { duration: durationMs },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followTarget?.kind, followTarget?.busId, followedBusLoc?.latitude, followedBusLoc?.longitude]);

  // The ride button stays visible: quiet ("Fit") while the map follows the
  // ride, filled ("Re-center") once the rider has moved it away. Treated as
  // following until the effect above starts following a new ride, so the
  // button doesn't flash filled for a frame when the ride begins.
  const rideFollowing = cameraMode === 'followRide'
    || (!!requestId && followedRideIdRef.current !== requestId);
  // A small pop when it switches, so the change is noticed.
  const rideButtonPop = useRef(new Animated.Value(1)).current;
  const { motionReduced } = useAccessibility();
  useEffect(() => {
    if (motionReduced) return;
    rideButtonPop.setValue(0.88);
    Animated.spring(rideButtonPop, { toValue: 1, ...MOTION.pop, useNativeDriver: true }).start();
  }, [rideFollowing, rideButtonPop, motionReduced]);

  // Zoom in once when the bus gets close — the same moment the driver's app
  // marks the request approachingAt and sends the "Bus On The Way!" push.
  // Keyed off the request doc (not the push) so it also works with push
  // notifications off, or when the app is opened from that push. Otherwise
  // the camera stays where the rider left it for the whole ride.
  const zoomedForRequestRef = useRef<string | null>(null);
  const rideBusLoc = resolvedDriverId ? busLocations[resolvedDriverId] : undefined;
  const approachingMs: number | null = (request as any)?.approachingAt?.toMillis?.() ?? null;
  useEffect(() => {
    if (!rideActive || !approachingMs || !requestId || !request?.stop || !rideBusLoc) return;
    if (zoomedForRequestRef.current === requestId) return;
    if (recentlyInteracted(2000)) return; // retried on the next bus update
    if (selectedBusId) return; // the rider is looking at a bus; retried after
    zoomedForRequestRef.current = requestId;
    // Also resumes following the ride if the rider had moved the map.
    fitToPoints(
      [
        { latitude: request.stop.latitude, longitude: request.stop.longitude },
        { latitude: rideBusLoc.latitude, longitude: rideBusLoc.longitude },
      ],
      'followRide',
      0.004,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rideActive, approachingMs, requestId, rideBusLoc?.latitude, rideBusLoc?.longitude]);

  // Haptic when the bus reaches the rider's stop (the driver's app stamps
  // arrivedAt). Only on the change itself — not when reopening the app on a
  // request that had already arrived.
  const arrivalSeenRef = useRef<{ requestId: string; arrived: boolean } | null>(null);
  const requestArrived = !!request?.arrivedAt;
  useEffect(() => {
    const id: string | null = request?.id ?? null;
    if (!id) { arrivalSeenRef.current = null; return; }
    const seen = arrivalSeenRef.current;
    if (seen?.requestId === id && !seen.arrived && requestArrived) hapticBusArrived();
    arrivalSeenRef.current = { requestId: id, arrived: requestArrived };
  }, [request?.id, requestArrived]);

  useEffect(() => {
    if (request?.status === 'completed') {
      Notifications.scheduleNotificationAsync({
        content: { title: 'Bus has arrived!', body: 'Your stop request has been completed.' },
        trigger: null,
      });
    }
  }, [request?.status]);

  useEffect(() => {
    if (
      rideActive &&
      driverId &&
      request.stop &&
      lastCoords.current[driverId] &&
      !notifiedRef.current
    ) {
      const driverLoc = lastCoords.current[driverId];
      const dist = getDistanceInMeters(
        driverLoc.latitude,
        driverLoc.longitude,
        request.stop.latitude,
        request.stop.longitude,
      );
      if (dist < 50) {
        showAlert('The bus is arriving at your pickup location!', 'Heads up!');
        notifiedRef.current = true;
      }
    }
  }, [request, driverId, activeBusIds]);

  useEffect(() => {
    if (!selectedBusId) return;
    const loc = busLocations[selectedBusId];
    if (!loc) return;
    setSelectedBusPopup((prev) => ({
      etaToYou: prev?.etaToYou ?? null,
      lastSeenText: formatLastSeen(loc.secondsAgo),
      driverName: prev?.driverName ?? null,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBusId, busLocations[selectedBusId ?? '']]);

  // Route details for the tapped bus. Recomputed only when the selected bus
  // moves (not on every other bus's update) — a few stops of cheap math.
  const selectedLoc = cardBusId ? busLocations[cardBusId] : undefined;
  const selectedBusRoute = useMemo(() => {
    if (!cardBusId || !selectedLoc) return null;
    const routeId = busRouteIds[cardBusId] ?? null;
    const route = routeId ? (org?.routes ?? []).find((r) => r.id === routeId) ?? null : null;
    const routeStops = route
      ? route.stopIds
          .map((id) => stops.find((st) => st.id === id))
          .filter((st): st is NonNullable<typeof st> => !!st)
      : [];
    const progress = route
      ? getBusProgress(
          routeStops,
          routePaths[route.id],
          selectedLoc,
          headingKnown.current.has(cardBusId) ? selectedLoc.heading : null,
          // The whole loop, so the card can still mark the rider's stop when
          // it's further than the few stops it lists (BusRouteTimeline).
          routeStops.length,
        )
      : null;

    // No route (or a 1-stop route): don't guess an order, just say where it is.
    let nearStop: string | null = null;
    if (!progress) {
      let best = Infinity;
      for (const st of stops) {
        const d = getDistanceInMeters(selectedLoc.latitude, selectedLoc.longitude, st.latitude, st.longitude);
        if (d < best) { best = d; nearStop = st.name; }
      }
      if (best > 400) nearStop = null;
      else if (best <= AT_STOP_METERS && nearStop) nearStop = `At ${nearStop}`;
      else if (nearStop) nearStop = `Near ${nearStop}`;
    }

    return {
      routeName: route?.name ?? null,
      routeColor: route?.color ?? null,
      progress,
      nearStop,
      runsUntil: getRunsUntilText(route, new Date(), org?.timezone),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardBusId, selectedLoc?.latitude, selectedLoc?.longitude, selectedLoc?.heading, busRouteIds, routePaths, org?.routes, org?.stops, org?.timezone]);

  // "Next bus is 2 stops away" for the stop card: the closest live bus, on
  // any route serving the stop, counted in stops along that route's loop.
  const stopNextBusText = (stopId: string): string | null => {
    let best: { stopsAway: number; atStop: boolean } | null = null;
    for (const busId of visibleBusIds) {
      const loc = busLocations[busId];
      const routeId = busRouteIds[busId];
      if (!loc || loc.onBreak || !routeId) continue;
      const route = orgRoutes.find((r) => r.id === routeId);
      if (!route) continue;
      const routeStops = route.stopIds
        .map((id) => stops.find((st) => st.id === id))
        .filter((st): st is NonNullable<typeof st> => !!st);
      const targetIdx = routeStops.findIndex((st) => st.id === stopId);
      if (targetIdx < 0) continue;
      const progress = getBusProgress(
        routeStops,
        routePaths[route.id],
        loc,
        headingKnown.current.has(busId) ? loc.heading : null,
        1,
      );
      if (!progress) continue;
      const n = routeStops.length;
      const atIdx = progress.atStop ? routeStops.findIndex((st) => st.name === progress.atStop) : -1;
      if (atIdx === targetIdx) return 'A bus is at this stop now';
      const fromIdx = atIdx >= 0 ? (atIdx + 1) % n : progress.nextPosition - 1;
      const stopsAway = (targetIdx - fromIdx + n) % n;
      if (!best || stopsAway < best.stopsAway) best = { stopsAway, atStop: false };
    }
    if (!best) return null;
    if (best.stopsAway === 0) return 'Next bus is heading here now';
    return `Next bus is ${best.stopsAway} stop${best.stopsAway === 1 ? '' : 's'} away`;
  };

  const selectedEtaTimerRef = useRef<NodeJS.Timeout | null>(null);
  const lastEtaFetchCoordsRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const lastEtaTargetRef = useRef<string | null>(null);

  useEffect(() => {
    if (selectedEtaTimerRef.current) clearInterval(selectedEtaTimerRef.current as any);
    selectedEtaTimerRef.current = null;

    if (!selectedBusId) return;

    const tick = async () => {
      try {
        // Read from the ref: this effect deliberately doesn't re-run on bus
        // updates (see its deps), so busLocations here would be stale.
        const busLoc = lastCoords.current[selectedBusId];
        // Time the bus to the rider's requested stop while they wait there,
        // otherwise to the rider.
        const target = waitingStopRef.current ?? userLocRef.current;
        if (!busLoc || !target) return;
        const targetKey = `${target.latitude},${target.longitude}`;
        const targetChanged = lastEtaTargetRef.current !== targetKey;
        if (targetChanged) {
          // Don't show the old target's time under the new label.
          lastEtaTargetRef.current = targetKey;
          lastEtaFetchCoordsRef.current = null;
          setSelectedBusPopup((prev) => (prev ? { ...prev, etaToYou: null } : prev));
        }

        // Skip if bus hasn't moved >30m since last fetch — avoids hammering directions API
        // while the bus is stopped at a stop or in traffic.
        const prev = lastEtaFetchCoordsRef.current;
        if (prev && getDistanceInMeters(prev.latitude, prev.longitude, busLoc.latitude, busLoc.longitude) < 30) return;

        lastEtaFetchCoordsRef.current = { latitude: busLoc.latitude, longitude: busLoc.longitude };

        const { eta: e } = await fetchDirections(
          { latitude: busLoc.latitude, longitude: busLoc.longitude },
          { latitude: target.latitude, longitude: target.longitude },
        );

        setSelectedBusPopup((prev) => ({
          etaToYou: e ?? prev?.etaToYou ?? null,
          lastSeenText: prev?.lastSeenText ?? null,
          driverName: prev?.driverName ?? null,
        }));
      } catch {}
    };

    tick();
    selectedEtaTimerRef.current = setInterval(tick, 15000) as any;

    return () => {
      if (selectedEtaTimerRef.current) clearInterval(selectedEtaTimerRef.current as any);
      selectedEtaTimerRef.current = null;
    };
    // Not keyed on busLocations: every bus's update gives every entry a new
    // object, which restarted the 15 s interval and fetched on each update
    // (a billed Routes request every ~4 s while the card is open). The
    // waiting stop is a dep so a new request re-times the bus right away.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBusId, waitingStopKey]);


  useEffect(() => {
    if (!requestId || !request) return;
    if (request.status !== 'pending' && request.status !== 'accepted') return;

    const createdAtMs = request?.createdAt?.toMillis?.() ?? null;
    if (!createdAtMs) return;

    const expiresAtMs = typeof request?.expiresAtMs === 'number' ? request.expiresAtMs : createdAtMs + STUDENT_REQUEST_TTL_MS;
    const remainingMs = expiresAtMs - Date.now();

    const expireRequest = async () => {
      if (!orgId || !requestId || expiryInFlightRef.current) return;
      expiryInFlightRef.current = true;
      try {
        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', requestId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (current?.status !== 'pending' && current?.status !== 'accepted') return;
          tx.update(ref, {
            status: 'cancelled',
            cancelledAt: serverTimestamp(),
            cancelledReason: 'ttl_expired_15m',
          });
        });
      } catch (err) {
        console.error('Failed to expire timed student request', err);
      } finally {
        expiryInFlightRef.current = false;
      }
    };

    if (remainingMs <= 0) {
      expireRequest();
      return;
    }

    const timeout = setTimeout(expireRequest, remainingMs);
    return () => clearTimeout(timeout);
  }, [request, requestId]);

  useEffect(() => {
    if (!request || (request.status !== 'pending' && request.status !== 'accepted')) {
      setTtlCountdown(null);
      return;
    }
    const update = () => {
      const createdAtMs = request?.createdAt?.toMillis?.() ?? null;
      if (!createdAtMs) { setTtlCountdown(null); return; }
      const expiresAtMs = typeof request?.expiresAtMs === 'number'
        ? request.expiresAtMs
        : createdAtMs + STUDENT_REQUEST_TTL_MS;
      const remainingMs = expiresAtMs - Date.now();
      if (remainingMs <= 0) { setTtlCountdown(null); return; }
      const mins = Math.ceil(remainingMs / 60000);
      setTtlCountdown(mins <= 1 ? 'Less than 1 min left' : `${mins} min left`);
    };
    update();
    const timer = setInterval(update, 10000);
    return () => clearInterval(timer);
  }, [request?.id, request?.status]);

  // Show pickup confirmation modal when driver marks boarding
  useEffect(() => {
    if (request?.status === 'awaiting_confirmation') {
      setShowPickupConfirm(true);
    }
  }, [request?.status]);

  // Auto-complete confirmation after 5 minutes if rider doesn't respond
  useEffect(() => {
    if (request?.status !== 'awaiting_confirmation' || !requestId || !orgId) return;
    const expiresAt: number = request?.confirmationExpiresAtMs ?? 0;
    const remaining = expiresAt - Date.now();

    const complete = async () => {
      if (confirmInFlightRef.current) return;
      confirmInFlightRef.current = true;
      try {
        await runTransaction(db, async (tx) => {
          const ref = doc(db, 'orgs', orgId, 'stopRequests', requestId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          const current = snap.data() as any;
          if (current?.status !== 'awaiting_confirmation') return;
          tx.update(ref, {
            status: 'completed',
            completedAt: serverTimestamp(),
            // A driver-logged boarding left unanswered is still a pickup; a
            // drive-by nobody confirmed is not (see isUnconfirmedDriveBy).
            completedReason: current?.completedReason === 'proximity_drive_by'
              ? 'unconfirmed_drive_by'
              : 'confirmation_auto_expired',
          });
        });
      } catch {
        // Non-critical
      } finally {
        confirmInFlightRef.current = false;
      }
    };

    if (remaining <= 0) { void complete(); return; }
    const timer = setTimeout(() => { void complete(); }, remaining);
    return () => clearTimeout(timer);
  }, [request?.status, request?.confirmationExpiresAtMs, requestId, orgId]);

  // Zoom in on a tapped stop. The stop card sits at the top of the screen,
  // so the camera centers a little north of the stop to keep the pin in the
  // lower-middle of the map, below the card. Never zooms out: if the rider
  // is already closer than STOP_ZOOM_DELTA, their zoom is kept.
  const STOP_ZOOM_DELTA = 0.006;
  const zoomToStop = (stop: { latitude: number; longitude: number }) => {
    const current = regionRef.current;
    const latDelta = Math.min(current?.latitudeDelta ?? STOP_ZOOM_DELTA, STOP_ZOOM_DELTA);
    const lonDelta = Math.min(current?.longitudeDelta ?? STOP_ZOOM_DELTA, STOP_ZOOM_DELTA);
    // Remember the view from before the first stop tap only, so hopping
    // between stops and then closing returns to the original view.
    if (!preStopZoomRef.current && current) {
      preStopZoomRef.current = { region: current, mode: cameraMode };
    }
    // A one-off framing: stop following a bus or ride so the camera
    // doesn't get pulled away from the stop (Fit brings the ride back).
    setCameraMode('free');
    markProgrammaticMove();
    mapRef.current?.animateToRegion(
      clampToBounds(
        {
          latitude: stop.latitude + latDelta * 0.12,
          longitude: stop.longitude,
          latitudeDelta: latDelta,
          longitudeDelta: lonDelta,
        },
        CLAMP_BOUNDS,
      ),
      FOLLOW_RETARGET_MS,
    );
  };

  const handleBusPress = async (id: string) => {
    const loc = busLocations[id];
    if (!loc) return;

    setSelectedBusId(id);
    setSelectedStopCardId(null);
    preStopZoomRef.current = null;
    setShowLocationList(false);

    // Zoom in on the bus now, then follow it while its card is open (see
    // the follow effect) — a live bus otherwise drives out of view.
    lastFollowRef.current = { target: `bus:${id}`, latitude: loc.latitude, longitude: loc.longitude };
    setCameraMode('followBus');
    const latDelta = regionRef.current ? regionRef.current.latitudeDelta / 1.5 : 0.008;
    const lonDelta = regionRef.current ? regionRef.current.longitudeDelta / 1.5 : 0.008;

    markProgrammaticMove();
    mapRef.current?.animateToRegion(
      clampToBounds(
        {
          latitude: loc.latitude,
          longitude: loc.longitude,
          latitudeDelta: latDelta,
          longitudeDelta: lonDelta,
        },
        CLAMP_BOUNDS,
      ),
      FOLLOW_RETARGET_MS,
    );

    // Show the card now; the driver's name fills in once it's loaded.
    pressedBusIdRef.current = id;
    setSelectedBusPopup({
      etaToYou: null,
      lastSeenText: formatLastSeen(loc.secondsAgo),
      driverName: driverFirstNames[id] ?? null,
    });

    const driverName = await getDriverFirstName(id);
    if (pressedBusIdRef.current !== id) return;
    setSelectedBusPopup((prev) => ({
      etaToYou: prev?.etaToYou ?? null,
      lastSeenText: prev?.lastSeenText ?? formatLastSeen(loc.secondsAgo),
      driverName,
    }));

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status === 'granted') {
        const userLoc = await Location.getCurrentPositionAsync({});
        userLocRef.current = { latitude: userLoc.coords.latitude, longitude: userLoc.coords.longitude };
      }
    } catch {}
  };

const handleRequest = async (entry: RequestableStop, childOverride?: ChildProfile) => {
  if (isRequestingStopRef.current) return;
  if (!busOnline) {
    showAlert('No buses are currently online. Please try again later.');
    return;
  }
  if (!studentUid) {
    showAlert('You must be logged in to request a stop.');
    return;
  }

  // Parents must select a child before confirming — if multiple, show picker
  if (role === 'parent') {
    if (childProfiles.length === 0) {
      showAlert('Add a child in "My Children" before requesting a stop.', 'No children added');
      return;
    }
    if (childProfiles.length > 1 && !selectedChild && !childOverride) {
      pendingChildRequestRef.current = entry;
      setShowChildPicker(true);
      return;
    }
  }

  const { stop: selectedStop, routeId: entryRouteId } = entry;

  // Only request on a route that has a bus to serve it right now: drivers see
  // only their own route's stops, so a request on a route with no bus would
  // be paired with another route's bus that never stops there (e.g. the
  // overnight Hotel Shuttle at 2 PM while the Terminal Loop runs).
  if (entryRouteId) {
    const entryRoute = orgRoutes.find((r) => r.id === entryRouteId) ?? null;
    if (entryRoute && !isRouteActive(entryRoute, new Date(), org?.timezone)) {
      const next = getNextOpenText(entryRoute, new Date(), org?.timezone);
      showAlert(
        `${entryRoute.name} isn't running right now.${next && next !== 'No upcoming hours found' ? ` ${next}.` : ''}`,
        'Route not running',
      );
      return;
    }
    if (!routeHasServingBus(entryRouteId, visibleBusIds, busRouteIds)) {
      showAlert(
        `No ${entryRoute?.name ?? 'bus on this route'} bus is online right now. Please try again shortly.`,
        'No bus on this route',
      );
      return;
    }
  }

  // Block requests from users who aren't physically near a stop.
  // Orgs can opt out via requireStopProximity: false (demo/review orgs where
  // testers are nowhere near the campus).
  if (stops.length > 0 && org?.requireStopProximity !== false) {
    if (!userLocRef.current) {
      showAlert(
        'Your location isn\'t available yet. Make sure GPS is enabled and wait a moment, then try again.',
        'Location required',
      );
      return;
    }
    const { latitude: ulat, longitude: ulng } = userLocRef.current;
    let nearestDist = Infinity;
    for (const s of stops) {
      const d = getDistanceInMeters(ulat, ulng, s.latitude, s.longitude);
      if (d < nearestDist) nearestDist = d;
    }
    if (nearestDist > STOP_REQUEST_RADIUS_M) {
      showAlert(
        `You're ${Math.round(nearestDist)} m from the nearest stop. Move within ${STOP_REQUEST_RADIUS_M} m of a stop shown on the map and try again.`,
        'Too far from a stop',
      );
      return;
    }
  }

  isRequestingStopRef.current = true;
  try {
    if (__DEV__) console.log('[handleRequest] auth.uid =', auth.currentUser?.uid, 'studentUid =', studentUid);

    let existing;
    try {
      existing = await getDocs(
        query(
          orgCol('stopRequests'),
          where('studentUid', '==', studentUid),
          where('status', 'in', ['pending', 'accepted', 'awaiting_confirmation']),
          limit(1),
        ),
      );
      if (__DEV__) console.log('[handleRequest] existing ok, empty?', existing.empty);
    } catch (e: any) {
      console.error('[handleRequest] existing query FAILED', e?.code, e?.message);
      throw e;
    }

    if (!existing.empty) {
      showAlert('You already have a stop in progress.');
      setShowLocationList(false);
      setSelectedStopKey(null);
      return;
    }

    try {
      const activeChild = childOverride ?? selectedChild ?? (childProfiles.length === 1 ? childProfiles[0] : null);
      const ref = await addDoc(orgCol('stopRequests'), {
        orgId: orgId,
        studentUid,
        studentEmail: studentEmail ?? null,
        childName: activeChild ? activeChild.name : null,
        childGrade: activeChild?.grade ?? null,
        stopId: selectedStop.id,
        stop: {
          id: selectedStop.id,
          name: selectedStop.name,
          latitude: selectedStop.latitude,
          longitude: selectedStop.longitude,
        },
        status: 'pending',
        driverUid: null,
        routeId: entryRouteId ?? null,
        createdAt: serverTimestamp(),
        expiresAtMs: Date.now() + STUDENT_REQUEST_TTL_MS,
      });

      if (__DEV__) console.log('[handleRequest] created stopRequest', ref.id);
      hapticRequestSent();
      if (orgId) void notifyDriversNewRequest(orgId);
    } catch (e: any) {
      console.error('[handleRequest] addDoc FAILED', e?.code, e?.message);
      throw e;
    }

    showAlert('Stop requested successfully!');
    setShowLocationList(false);
    setSelectedStopKey(null);
  } catch (err: any) {
    console.error('[MapScreen][handleRequest] FAILED', {
      code: err?.code,
      message: err?.message,
      err,
    });

    // Keep infrastructure details out of user-facing copy — the code and
    // message are already in the console/Sentry log above for diagnosis.
    showAlert(
      "We couldn't request your stop just now. Please try again in a moment — if it keeps happening, contact your administrator.",
      'Request failed',
    );
  } finally {
    isRequestingStopRef.current = false;
  }
};

// Shared by the stop list row and the map pin so both ask the same
// "Request pickup at X?" question before calling handleRequest.
const confirmAndRequest = (entry: RequestableStop) => {
  setConfirmSheet({ type: 'request', entry });
};

const handleConfirmSheetConfirm = async () => {
  const pending = confirmSheet;
  setConfirmSheet(null);
  if (!pending) return;

  if (pending.type === 'request') {
    setSelectedStopKey(pending.entry.key);
    handleRequest(pending.entry);
    return;
  }

  // cancelRequest
  if (!requestId || !orgId) return;
  await updateDoc(doc(db, 'orgs', orgId, 'stopRequests', requestId), {
    status: 'cancelled',
    cancelledAt: serverTimestamp(),
    cancelledReason: 'student_cancelled',
  });
  setRequest(null);
  setRequestId(null);
  setRouteCoords([]);
  fullRouteRef.current = [];
  setEta(null);
  setStopsBefore(null);
};

  // Org hasn't configured stops + boundaries yet — show a friendly placeholder
  const orgReady = !!(org && org.mapBoundingBox && (org.stops?.length ?? 0) >= 2);

  // First-login tour: which of its controls are on screen right now.
  const tourTargets: RoleTourTarget[] = ['mapButtons'];
  if (searchBar.value) tourTargets.push('requestBar');
  if (parentCta.value) tourTargets.push('linkChild');
  if (childPill.value) tourTargets.push('childPill');
  if (orgRoutes.length > 1 && !rideActive) tourTargets.push('routeFilter');
  useRoleTourReport(mapFocused && orgReady && !!region && ownRequestReady, tourTargets);

  if (org && !orgReady) {
    return (
      <SafeAreaView edges={['top', 'left', 'right', 'bottom']} style={styles.notReadyContainer}>
        <Icon name="directions-bus" size={56} color={primaryColor} style={{ marginBottom: 20 }} />
        <Text style={styles.notReadyTitle}>Almost there!</Text>
        <Text style={styles.notReadyBody}>
          Your administrator hasn't finished setting up stops and routes yet.
          Check back once the map is configured.
        </Text>
      </SafeAreaView>
    );
  }

  if (!region || !ownRequestReady) {
    return (
      <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.center}>
        <ActivityIndicator size="large" color={primaryColor} />
        {!ownRequestReady ? <Text style={{ marginTop: 10, color: GRAY_600 }}>Syncing your ride…</Text> : null}
      </SafeAreaView>
    );
  }

  const cardLift = Math.min(bottomCardHeight, 260) + 10;
  const buttonsLift = rideCard.anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, cardLift],
  });
  const topOverlay = insets.top + 12;
  // Warning banners sit below the search bar and status pill. The container
  // doesn't pad the top safe area, so a fixed offset hides them behind the
  // status bar.
  const bannerTop = topOverlay + (role === 'parent' ? 156 : 110);


  const fabBottom = insets.bottom + 18;

  return (
    <SafeAreaView edges={['left', 'right']} style={{ flex: 1, backgroundColor: BACKGROUND_COLOR }}>
      {searchBar.value && (
        <Animated.View
          pointerEvents={searchBar.exiting ? 'none' : 'box-none'}
          style={[styles.chromeLayer, { zIndex: 100, elevation: 5 }, presenceStyle(searchBar.anim, { rise: -6, scale: 1 })]}
        >
          <TouchableOpacity
            ref={tour.target('requestBar')}
            onLayout={tour.relayout}
            style={[styles.searchContainer, { top: role === 'parent' ? topOverlay + 46 : topOverlay, borderColor: primaryColor + '30', shadowColor: primaryColor }, (!busOnline || !serviceIsOpen) && styles.searchContainerOffline]}
            onPress={() => {
              if (!serviceIsOpen) {
                showAlert('Service is currently closed. Check the hours shown on the map.');
                return;
              }
              if (!busOnline) {
                showAlert('No buses are currently online. Please try again later.');
                return;
              }
              setShowLocationList((prev) => !prev);
            }}
            activeOpacity={0.8}
          >
            <Icon name="place" size={18} color={busOnline && serviceIsOpen ? primaryColor : GRAY_400} style={{ marginRight: 6 }} />
            <Text style={[styles.searchText, (!busOnline || !serviceIsOpen) && styles.searchTextOffline]}>
              {!serviceIsOpen ? 'Service closed' : !busOnline ? 'No buses online' : selectedStopKey === null ? 'Request a stop' : requestableStops.find((e) => e.key === selectedStopKey)?.stop.name ?? 'Request a stop'}
            </Text>
            <Icon name="keyboard-arrow-down" size={24} color={busOnline && serviceIsOpen ? primaryColor : GRAY_400} />
          </TouchableOpacity>
        </Animated.View>
      )}

      {/* Parent: "Link a child" CTA when no children are linked yet */}
      {parentCta.value && (
        <Animated.View
          pointerEvents={parentCta.exiting ? 'none' : 'box-none'}
          style={[styles.chromeLayer, { zIndex: 90, elevation: 4 }, presenceStyle(parentCta.anim, { rise: -6, scale: 1 })]}
        >
          <TouchableOpacity
            ref={tour.target('linkChild')}
            style={[styles.parentCtaCard, { top: topOverlay }]}
            onPress={() => navigation.navigate('ParentChildLink')}
            activeOpacity={0.85}
          >
            <Icon name="child-care" size={22} color={primaryColor} />
            <View style={{ flex: 1 }}>
              <Text style={styles.parentCtaTitle}>Link a child to get started</Text>
              <Text style={styles.parentCtaBody}>Tap here to add your child's account so you can track their shuttle.</Text>
            </View>
            <Icon name="chevron-right" size={20} color={primaryColor} />
          </TouchableOpacity>
        </Animated.View>
      )}

      {/* Parent: active child indicator pill */}
      {childPill.value && (
        <Animated.View
          pointerEvents={childPill.exiting ? 'none' : 'box-none'}
          style={[styles.chromeLayer, { zIndex: 90, elevation: 3 }, presenceStyle(childPill.anim, { rise: -6, scale: 1 })]}
        >
          <TouchableOpacity
            ref={tour.target('childPill')}
            style={[styles.activeChildPill, { top: topOverlay, borderColor: primaryColor + '40' }]}
            onPress={() => childProfiles.length > 1 && setShowChildPicker(true)}
            activeOpacity={childProfiles.length > 1 ? 0.7 : 1}
          >
            <View style={[styles.activeChildDot, { backgroundColor: primaryColor }]} />
            <Text style={[styles.activeChildText, { color: primaryColor }]}>
              Tracking {childPill.value.name.split(' ')[0]}
            </Text>
            {childProfiles.length > 1 && (
              <Icon name="swap-horiz" size={16} color={primaryColor} style={{ marginLeft: 2 }} />
            )}
          </TouchableOpacity>
        </Animated.View>
      )}

      {mapTips.value && (
        <Animated.View
          pointerEvents={mapTips.exiting ? 'none' : 'box-none'}
          style={[styles.chromeLayer, { zIndex: 90 }, presenceStyle(mapTips.anim, { rise: -6, scale: 1 })]}
        >
          <View style={[styles.tipContainer, {
            top: role === 'parent' && childProfiles.length === 0
              ? topOverlay + 96    // CTA card (~82px) + 14 gap
              : role === 'parent' && childProfiles.length > 0
                ? topOverlay + 116  // pill (36) + gap (10) + search bar (50) + gap (20)
                : topOverlay + 60,  // search bar (50) + gap (10)
          }]}>
            <AnnouncementBanner orgId={org?.orgId} style={{ marginBottom: 10 }} />
            {/* One compact status pill instead of large cards covering the map. */}
            {!serviceIsOpen ? (
              <TouchableOpacity
                style={styles.statusPill}
                onPress={() => (navigation as any).navigate('Routes')}
                accessibilityRole="button"
                accessibilityHint="Opens route hours"
              >
                <Icon name="schedule" size={15} color={GRAY_700} />
                <Text style={styles.statusPillText} numberOfLines={1}>
                  Closed{closedNextOpenText ? ` · ${closedNextOpenText}` : ''}
                </Text>
                <Icon name="chevron-right" size={16} color={GRAY_400} />
              </TouchableOpacity>
            ) : !busOnline ? (
              <View style={styles.statusPill}>
                <Icon name="directions-bus" size={15} color={GRAY_500} />
                <Text style={styles.statusPillText} numberOfLines={1}>No buses online yet · check back shortly</Text>
              </View>
            ) : shownBusIds.length === 0 ? (
              // Buses are running, just not on the routes the rider is watching.
              <View style={styles.statusPill}>
                <Icon name="directions-bus" size={15} color={GRAY_500} />
                <Text style={styles.statusPillText} numberOfLines={1}>No buses on your routes right now</Text>
              </View>
            ) : (
              // Counts only the buses on the map: the watched routes (plus the
              // rider's own ride), not every bus in the org.
              <View style={styles.statusPill}>
                <View style={styles.busCountDot} />
                <Text style={styles.statusPillText}>
                  {shownBusIds.length} bus{shownBusIds.length !== 1 ? 'es' : ''} online
                </Text>
              </View>
            )}
            {serviceIsOpen && busOnline && showMapTip && (
              <View style={{ marginTop: 8 }}>
                <InfoBanner
                  icon="lightbulb-outline"
                  title={role === 'parent' ? 'Live tracking' : 'Quick pointers'}
                  description={role === 'parent'
                    ? 'Tap a bus to see its ETA and next stop. Your child\'s pickup status will appear below.'
                    : 'Tap "Request a stop" to pick your pickup, or tap a bus to see its ETA and next stop.'}
                />
                <TouchableOpacity
                  style={styles.tipClose}
                  onPress={dismissMapTip}
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss tip"
                >
                  <Icon name="close" size={16} color={GRAY_400} />
                </TouchableOpacity>
              </View>
            )}
          </View>
        </Animated.View>
      )}

      {stopList.value && (
        <TouchableWithoutFeedback onPress={() => setShowLocationList(false)}>
          <Animated.View
            style={[styles.overlay, { opacity: stopList.anim }]}
            pointerEvents={stopList.exiting ? 'none' : 'auto'}
          >
            {/* Drops down from the "Request a stop" bar above it. */}
            <Animated.View style={[
              styles.locationListContainer,
              { top: role === 'parent' ? topOverlay + 106 : topOverlay + 60 },
              presenceStyle(stopList.anim, { rise: -8, scale: 0.98 }),
            ]}>
              <FlatList
                // Stops on routes that aren't running go last, dimmed. They stay
                // tappable: handleRequest explains when the route opens.
                data={(watchedRouteIds.length > 0
                  ? requestableStops.filter((e) => !e.routeId || watchedRouteIds.includes(e.routeId))
                  : requestableStops
                ).slice().sort((a, b) => Number(isEntryClosed(a)) - Number(isEntryClosed(b)))}
                keyExtractor={(item) => item.key}
                renderItem={({ item }) => {
                  const closed = isEntryClosed(item);
                  const opens = closed && item.routeId ? closedRouteNextOpen[item.routeId] : '';
                  return (
                    <TouchableOpacity
                      style={styles.locationItem}
                      onPress={() => confirmAndRequest(item)}
                      accessibilityHint={closed ? 'This route is not running right now' : undefined}
                    >
                      <Text style={[styles.locationText, closed && styles.locationTextClosed]}>
                        {item.stop.name}{item.routeName ? ` — ${item.routeName}` : ''}
                      </Text>
                      {closed ? (
                        <Text style={styles.locationRouteMetaClosed}>
                          Not running{opens ? ` · ${opens}` : ''}
                        </Text>
                      ) : item.routeName && item.position !== null ? (
                        <Text style={styles.locationRouteMeta}>
                          Stop {item.position} of {item.totalStops}
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                  );
                }}
              />
            </Animated.View>
          </Animated.View>
        </TouchableWithoutFeedback>
      )}

      <MapView
        ref={mapRef}
        provider={PROVIDER_GOOGLE}
        style={styles.map}
        initialRegion={region ?? INITIAL_REGION}
        mapPadding={mapPadding}
        showsUserLocation
        showsMyLocationButton={false}
        showsCompass={false}
        showsScale={false}
        rotateEnabled={false}
        pitchEnabled={false}
        customMapStyle={grayscaleMapStyle}
        onPanDrag={markUserInteraction}
        onTouchStart={markUserInteraction}
        onTouchEnd={() => {
          setTimeout(() => {
            userInteractingRef.current = false;
          }, 250);
        }}
        onRegionChangeComplete={(newRegion, details) => {
          regionRef.current = newRegion;
          updateStopLabels(newRegion);
          // Zoom changes which buses overlap on screen; regroup them.
          updateBusGroups(newRegion);
          // A drag or pinch stops any following. isGesture (Google provider)
          // also catches gestures made while a follow animation is running,
          // which the programmatic-move window would otherwise swallow.
          if (details?.isGesture || (!isProgrammaticMove() && userInteractingRef.current)) {
            setCameraMode('free');
            preStopZoomRef.current = null;
          }
        }}
      >
        {/* Campus boundary — convex hull of all stops */}
        {campusHull.length >= 3 && (
          <Polygon
            coordinates={campusHull}
            strokeColor={primaryColor + '40'}
            fillColor={primaryColor + '08'}
            strokeWidth={1}
            lineDashPattern={[6, 6]}
          />
        )}

        {/* Stops on other routes than the watched one stay mounted and are
            hidden via opacity, like buses (see the marker note below). So is
            the ride's destination stop, which the flag marker replaces. */}
        {stops.map((stop) => {
          const stopStyle = stopStyles[stop.id];
          const filteredOut = stopStyle?.visible === false
            || (rideActive && stop.id === destinationStopId);
          return (
            <Marker
              key={`${stop.id}-${primaryColor}`}
              coordinate={{ latitude: stop.latitude, longitude: stop.longitude }}
              anchor={{ x: 0.5, y: 1 }}
              // Constant zIndex — see the zIndex note on the bus markers.
              zIndex={2}
              opacity={filteredOut ? 0 : 1}
              tracksViewChanges={forceStopTracks}
              onPress={() => {
                if (filteredOut) return;
                // Show the stop's info card first instead of jumping straight
                // into a request — avoids accidental requests from a mistap.
                if (selectedBusId) closeSelectedBus();
                setShowLocationList(false);
                setGroupChooser(null);
                setSelectedStopCardId(stop.id);
                zoomToStop(stop);
              }}
            >
              <MapMarker
                label={stop.name}
                color={stopStyle?.color}
                dots={stopStyle?.dots}
                labelHidden={filteredOut || (!visibleLabelIds.has(stop.id) && stop.id !== selectedStopCardId)}
              />
            </Marker>
          );
        })}

        {/* Ride destination pin and ETA line: always mounted, hidden while
            there's no ride (opacity 0 / a zero-length line), and placed before the
            bus markers. Mounting them only during a ride inserted and removed
            map children before the route lines — on iOS (Google provider + New
            Architecture interop) that pairs later children with the wrong
            native views, and the ride's bus and its stop went blank when the
            ride ended. See the marker note below.
            With no ride the line is a zero-length path rather than []:
            react-native-maps' iOS Google polyline ignores an empty coordinate
            list and keeps drawing the previous line. */}
        <Marker
          coordinate={idleRidePoint}
          anchor={{ x: 0.5, y: 1 }}
          tracksViewChanges={forceStopTracks}
          opacity={rideActive && request?.stop ? 1 : 0}
          zIndex={10}
        >
          <MapMarker icon="flag" label={request?.stop?.name ?? ''} color={SUCCESS_COLOR} />
        </Marker>
        <Polyline
          coordinates={rideLineCoords}
          strokeWidth={2}
          strokeColor={primaryColor + '40'}
          strokeColors={[primaryColor + '40']}
          lineCap="round"
          lineJoin="round"
          zIndex={1}
        />
        <Polyline
          coordinates={rideLineCoords}
          strokeWidth={5}
          strokeColor={primaryColor}
          strokeColors={[primaryColor]}
          lineCap="round"
          lineJoin="round"
          zIndex={2}
        />

        {/* Route lines along the roads (routes with a saved path). Polylines
            pass strokeColors as well as strokeColor: with the Google provider
            on iOS (react-native-maps 1.20) strokeColor alone is overridden by
            a default style span and renders blue. Key includes the path so a
            changed route replaces its line rather than mutating it.
            Every route's lines stay mounted; routes the rider isn't watching
            are drawn with no width and no color. Adding/removing map children
            as the filter changes made the RN legacy-view interop (New
            Architecture) pair later children with the wrong native views —
            stop pins and buses went blank. See the marker note above.
            Two passes — every white outline, then every colored line — with
            zIndex keeping outlines under all colored lines, so on roads shared
            by several routes the colors overlap instead of being covered. */}
        {routeLines.map(({ coords, key, hidden }) => {
          const casingColor = hidden ? HIDDEN_LINE_COLOR : ROUTE_LINE_CASING;
          return (
            <Polyline
              key={`route-casing-${key}`}
              coordinates={coords}
              strokeColor={casingColor}
              strokeColors={[casingColor]}
              strokeWidth={hidden ? 0 : 7}
              lineCap="round"
              lineJoin="round"
              zIndex={0}
            />
          );
        })}
        {routeLines.map(({ route: r, coords, key, hidden }) => {
          const lineColor = hidden ? HIDDEN_LINE_COLOR : (r.color ?? primaryColor) + '99';
          return (
            <Polyline
              key={`route-path-${key}`}
              coordinates={coords}
              strokeColor={lineColor}
              strokeColors={[lineColor]}
              strokeWidth={hidden ? 0 : 4}
              lineCap="round"
              lineJoin="round"
              zIndex={1}
            />
          );
        })}

        {/*
          Bus markers come LAST among the map's children, one marker per slot
          (see busSlots). On iOS the map is a legacy view under the New
          Architecture interop (react-native-maps 1.20, Google provider), which
          mishandles children inserted or removed anywhere but the end of the
          list: later children got paired with the wrong native views (stop
          pins and buses went blank, phantom buses appeared) and it could crash
          the app (out-of-range insert in AIRGoogleMap). So every other map
          child is always mounted, a bus keeps its slot while it's online, a
          free slot stays mounted (invisible), and the pool only grows at the
          end. Badges live inside the bus marker's own view (always mounted,
          shown via opacity) and the bus info card is rendered outside the map.
        */}
        {busSlots.map((slotBusId, slot) => {
          // An empty slot renders the same marker tree, invisible and inert.
          const id = slotBusId ?? '';
          const empty = !slotBusId || !busLocations[slotBusId];
          const loc = empty
            ? { ...idleRidePoint, heading: 0, onBreak: false, lastUpdated: new Date() }
            : busLocations[id];

          const animatedCoord = empty ? undefined : busRegions.current[id];
          // The rider's own bus during a ride shows its ETA above it.
          const badges = busBadges(id, loc);
          const { updateAgeSeconds } = badges;
          const showLateLabel = !empty && badges.showLateLabel;
          const rideEtaText = empty ? null : badges.rideEtaText;
          // Each bus is drawn in its route's color so riders can tell which
          // bus is which at a glance; no route → the org color.
          const busRoute = orgRoutes.find((r) => r.id === busRouteIds[id]);
          const busColor = busRoute?.color ?? primaryColor;
          const group = busGroups[id];
          const filteredOut = empty || !shownBusIds.includes(id);
          const hiddenInGroup = filteredOut || (!!group && group.lead !== id);
          const groupCount = group && group.lead === id ? group.members.length : 0;

          return (
            <MarkerAnimated
              key={`bus-slot-${slot}`}
              coordinate={animatedCoord ?? { latitude: loc.latitude, longitude: loc.longitude }}
              anchor={{ x: 0.5, y: 0.5 }}
              onPress={() => {
                if (filteredOut) return;
                if (group) openGroupChooser(group.members);
                else handleBusPress(id);
              }}
              // Badge changes bump forceBusTracks (busBadgeKey), like moves and recolors.
              tracksViewChanges={!empty && forceBusTracks}
              opacity={hiddenInGroup ? 0 : 1}
              // zIndex must never change: Fabric orders a view's children by
              // zIndex (markers are position: absolute), so changing it moves
              // the marker in the native child list — the remove + mid-list
              // insert that the legacy interop mishandles (blank markers, and
              // an out-of-range insert crash in AIRGoogleMap). Hidden markers
              // use opacity only.
              zIndex={50}
            >
              {/* Equal-height badge slots above and below keep the bus centered on the anchor. */}
              <View style={styles.busMarkerWrap}>
                <View style={[styles.busBadgeSlot, { opacity: loc.onBreak || rideEtaText ? 1 : 0 }]}>
                  {rideEtaText ? (
                    <View style={[styles.etaBadge, { backgroundColor: primaryColor }]}>
                      <Text style={styles.etaBadgeText}>{rideEtaText}</Text>
                    </View>
                  ) : (
                    <View style={styles.onBreakBadge}>
                      <Text style={styles.onBreakBadgeText}>On Break</Text>
                    </View>
                  )}
                </View>
                <View style={styles.busIconWrap}>
                  {/* Drawn in steps, so a tiny turn doesn't need a redraw (see drawnHeading). */}
                  <BusIcon color={busColor} heading={drawnHeading(loc.heading)} />
                  {/* Count for overlapping buses — always mounted, shown via opacity. */}
                  <View style={[styles.busCountBadge, { backgroundColor: primaryColor, opacity: groupCount > 1 ? 1 : 0 }]}>
                    <Text style={styles.busCountBadgeText}>{groupCount > 1 ? groupCount : ''}</Text>
                  </View>
                </View>
                <View style={[styles.busBadgeSlot, { opacity: showLateLabel ? 1 : 0 }]}>
                  <View style={styles.lateUpdateBadge}>
                    <Text style={styles.lateUpdateBadgeText}>Updated {formatLastSeen(updateAgeSeconds)}</Text>
                  </View>
                </View>
              </View>
            </MarkerAnimated>
          );
        })}
      </MapView>

      {locationPermDenied && (
        <View style={[styles.locationDeniedBanner, { top: bannerTop }]}>
          <Icon name="location-off" size={20} color={WHITE} />
          <Text style={styles.locationDeniedText}>Location access is off</Text>
          <TouchableOpacity
            onPress={() => Linking.openSettings()}
            style={styles.locationDeniedBtn}
            activeOpacity={0.8}
          >
            <Text style={styles.locationDeniedBtnText}>Enable</Text>
          </TouchableOpacity>
        </View>
      )}

      {org?.subscriptionStatus === 'past_due' && (
        // Stacks under the location banner when both show.
        <View style={[styles.pastDueBanner, { top: bannerTop + (locationPermDenied ? 56 : 0) }]}>
          <Icon name="warning" size={15} color={WARNING_DARK} />
          <Text style={styles.pastDueBannerText}>
            Service may be interrupted — contact your administrator.
          </Text>
        </View>
      )}

      <Animated.View
        ref={tour.target('mapButtons')}
        onLayout={tour.relayout}
        pointerEvents="box-none"
        style={[
          styles.fabWrapBottomLeft,
          {
            bottom: fabBottom,
            transform: [{ translateY: Animated.multiply(buttonsLift, -1) }],
          },
        ]}
      >
        <TouchableOpacity
          style={styles.fab}
          onPress={centerOnUser}
          activeOpacity={0.9}
          accessibilityRole="button"
          accessibilityLabel="Center on my location"
        >
          <Icon name="my-location" size={22} color={GRAY_900} />
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.fab}
          onPress={fitStops}
          activeOpacity={0.9}
          accessibilityRole="button"
          accessibilityLabel="Show all stops"
        >
          <Icon name="map" size={22} color={GRAY_900} />
        </TouchableOpacity>

        {!rideActive && shownBusIds.length > 0 && (
          <TouchableOpacity
            style={styles.fab}
            onPress={() => {
              const points = shownBusIds
                .map((id) => busLocations[id])
                .filter(Boolean)
                .map((b) => ({ latitude: b.latitude, longitude: b.longitude }));
              fitToPoints(points, 'overview', 0.008);
            }}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel="Show all buses"
          >
            <Icon name="directions-bus" size={22} color={GRAY_900} />
          </TouchableOpacity>
        )}

        {rideActive && (
          <Animated.View style={{ transform: [{ scale: rideButtonPop }] }}>
            <TouchableOpacity
              style={rideFollowing
                ? [styles.fabPrimary, styles.fabPrimaryQuiet, { borderColor: primaryColor + '55' }]
                : [styles.fabPrimary, { backgroundColor: primaryColor }]}
              onPress={() => fitActiveRide()}
              activeOpacity={0.9}
              accessibilityRole="button"
              accessibilityLabel={rideFollowing ? 'Fit map to active ride' : 'Re-center map on your ride'}
              accessibilityHint={rideFollowing ? 'The map is following your ride' : 'The map stopped following your ride when you moved it'}
            >
              <Icon name={rideFollowing ? 'alt-route' : 'navigation'} size={22} color={rideFollowing ? primaryColor : WHITE} />
              <Text style={[styles.fabPrimaryText, rideFollowing && styles.fabPrimaryQuietText]}>
                {rideFollowing ? 'Fit' : 'Re-center'}
              </Text>
            </TouchableOpacity>
          </Animated.View>
        )}
      </Animated.View>

      {/* "Now watching" route filter — bottom right, opposite the map buttons,
          to keep the top of the map clear. Only when there's a choice to make;
          hidden during a ride (the ride card owns the bottom then). */}
      {orgRoutes.length > 1 && !rideActive && (
        <Animated.View
          pointerEvents="box-none"
          style={[
            styles.fabWrapBottomRight,
            {
              bottom: fabBottom,
              transform: [{ translateY: Animated.multiply(buttonsLift, -1) }],
            },
          ]}
        >
          <TouchableOpacity
            ref={tour.target('routeFilter')}
            style={[styles.watchingFab, {
              borderColor: (watchedRoutes.length === 1 ? watchedRoutes[0].color ?? primaryColor : GRAY_300) + '88',
            }]}
            onPress={() => setShowRoutePicker(true)}
            activeOpacity={0.9}
            accessibilityRole="button"
            accessibilityLabel={`Now watching ${watchedRoutes.length > 0 ? watchedRoutes.map((r) => r.name).join(', ') : 'all routes'}`}
            accessibilityHint="Choose which routes to show on the map"
          >
            {watchedRoutes.length > 0 ? (
              <View style={styles.watchingDots}>
                {watchedRoutes.slice(0, 3).map((r) => (
                  <View key={r.id} style={[styles.watchingDot, { backgroundColor: r.color ?? primaryColor }]} />
                ))}
              </View>
            ) : (
              <Icon name="layers" size={18} color={GRAY_700} />
            )}
            <Text style={styles.watchingName} numberOfLines={1}>{watchedRoutesLabel(watchedRoutes)}</Text>
            <Icon name="keyboard-arrow-up" size={18} color={GRAY_500} />
          </TouchableOpacity>
        </Animated.View>
      )}

      {groupChooser && !selectedBusId && (
        <TouchableWithoutFeedback onPress={() => setGroupChooser(null)}>
          <View style={styles.transparentOverlay} />
        </TouchableWithoutFeedback>
      )}
      {chooser.value && (() => {
        const chooserIds = chooser.value;
        return (
          <Animated.View
            style={[styles.busInfoCardWrap, { top: topOverlay }, presenceStyle(chooser.anim, { rise: 6, scale: 0.92 })]}
            pointerEvents={chooser.exiting ? 'none' : 'box-none'}
          >
            <View style={[styles.busCloudInner, { backgroundColor: WHITE }]}>
              <View style={styles.busCloudHeader}>
                <Text style={[styles.busCloudTitle, { flex: 1 }]}>
                  {chooserIds.length} buses here
                </Text>
                <TouchableOpacity
                  onPress={() => setGroupChooser(null)}
                  hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel="Close"
                >
                  <Icon name="close" size={18} color={GRAY_400} />
                </TouchableOpacity>
              </View>
              {chooserIds.filter((id) => busLocations[id]).map((id) => {
                const route = orgRoutes.find((r) => r.id === busRouteIds[id]);
                const loc = busLocations[id];
                return (
                  <TouchableOpacity
                    key={id}
                    style={styles.groupRow}
                    onPress={() => { setGroupChooser(null); handleBusPress(id); }}
                    accessibilityRole="button"
                  >
                    <Icon name="directions-bus" size={20} color={route?.color ?? primaryColor} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.groupRowTitle}>{route?.name ?? 'Shuttle'}</Text>
                      <Text style={styles.groupRowSub}>
                        Driver: {driverFirstNames[id] ?? '…'}{loc.onBreak ? ' · On break' : ''}
                      </Text>
                    </View>
                    <Icon name="chevron-right" size={20} color={GRAY_400} />
                  </TouchableOpacity>
                );
              })}
            </View>
          </Animated.View>
        );
      })()}

      {selectedStopCardId && !selectedBusId && (
        <TouchableWithoutFeedback onPress={closeStopCard}>
          <View style={styles.transparentOverlay} />
        </TouchableWithoutFeedback>
      )}
      {stopCard.value && (() => {
        const stop = stops.find((st) => st.id === stopCard.value);
        if (!stop) return null;
        const entries = requestableStops.filter((e) => e.stop.id === stop.id);
        const nextBusText = stopNextBusText(stop.id);
        const runningEntries = entries.filter((e) => !isEntryClosed(e));
        const allRoutesClosed = entries.length > 0 && runningEntries.length === 0;
        const closedOpens = allRoutesClosed && entries[0].routeId ? closedRouteNextOpen[entries[0].routeId] : '';
        const canRequestNow = serviceIsOpen && busOnline && !rideActive && runningEntries.length > 0
          // A parent with several children and none chosen yet still can —
          // handleRequest asks who the pickup is for.
          && (role !== 'parent' || childProfiles.length > 0);
        const blockedReason = rideActive
          ? 'You already have a ride requested.'
          : allRoutesClosed
          ? `${entries.length === 1 && entries[0].routeName ? `${entries[0].routeName} isn't` : 'No route here is'} running right now${closedOpens ? ` · ${closedOpens}` : ''}.`
          : !serviceIsOpen
          ? `Service is closed${closedNextOpenText ? ` · ${closedNextOpenText}` : ''}.`
          : !busOnline
          ? 'No buses are online right now.'
          : role === 'parent' && childProfiles.length === 0
          ? 'Link a child to request a pickup.'
          : null;
        return (
          <>
            <Animated.View
              style={[
                styles.busInfoCardWrap,
                { top: topOverlay },
                presenceStyle(stopCard.anim),
              ]}
              pointerEvents={stopCard.exiting ? 'none' : 'box-none'}
            >
              <View style={[styles.busCloudInner, { backgroundColor: WHITE }]}>
                <View style={styles.busCloudHeader}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.busCloudTitle} numberOfLines={2}>{stop.name}</Text>
                    {entries.some((e) => e.routeName) && (
                      // One line per route — an airport terminal can be on several.
                      <Text style={styles.busCloudSubtitle} numberOfLines={Math.max(2, entries.length)}>
                        {entries
                          .filter((e) => e.routeName)
                          .map((e) => `${e.routeName}${e.position !== null ? ` · stop ${e.position} of ${e.totalStops}` : ''}${isEntryClosed(e) ? ' · not running' : ''}`)
                          .join('\n')}
                      </Text>
                    )}
                  </View>
                  <TouchableOpacity
                    onPress={closeStopCard}
                    hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel="Close stop info"
                  >
                    <Icon name="close" size={18} color={GRAY_400} />
                  </TouchableOpacity>
                </View>

                {nextBusText ? <Text style={styles.busCloudStop}>{nextBusText}</Text> : null}

                {blockedReason ? (
                  <Text style={styles.busCloudMuted}>{blockedReason}</Text>
                ) : null}

                {canRequestNow && (
                  <TouchableOpacity
                    style={[styles.stopCardBtn, { backgroundColor: primaryColor }]}
                    onPress={() => {
                      setSelectedStopCardId(null);
                      if (runningEntries.length === 1) {
                        confirmAndRequest(runningEntries[0]);
                      } else {
                        // Served by more than one route — let the rider pick which.
                        setSelectedStopKey(null);
                        setShowLocationList(true);
                      }
                    }}
                    accessibilityRole="button"
                  >
                    <Icon name="place" size={18} color={WHITE} />
                    <Text style={styles.stopCardBtnText}>
                      {runningEntries.length === 1 ? 'Request pickup here' : 'Choose a route to request'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </Animated.View>
          </>
        );
      })()}

      {selectedBusId && (
        <TouchableWithoutFeedback onPress={closeSelectedBus}>
          <View style={styles.transparentOverlay} />
        </TouchableWithoutFeedback>
      )}

      {cardBusId && busLocations[cardBusId] && (() => {
        const loc = busLocations[cardBusId];
        const busCardColor = selectedBusRoute?.routeColor ?? primaryColor;
        const etaChipText = busEtaChipText({
          etaText: selectedBusPopup?.etaToYou ?? null,
          riderStop: waitingStop?.name ?? null,
          atStop: selectedBusRoute?.progress?.atStop ?? null,
          upcoming: selectedBusRoute?.progress?.upcoming ?? null,
        });
        return (
          <Animated.View
            pointerEvents={busCard.exiting ? 'none' : 'box-none'}
            style={[
              styles.busInfoCardWrap,
              { top: topOverlay },
              presenceStyle(busCard.anim, { rise: 6, scale: 0.92 }),
            ]}
          >
            <View style={styles.busCloudInner}>
              <View style={styles.busCloudHeader}>
                <View style={{ flex: 1 }}>
                  <View style={styles.busTitleRow}>
                    <View style={[styles.busRouteDot, { backgroundColor: busCardColor }]} />
                    <Text style={styles.busCloudTitle} numberOfLines={1}>
                      {selectedBusRoute?.routeName ?? 'Shuttle'}
                    </Text>
                  </View>
                  {/* Always laid out (the name always resolves, "Driver" at
                      worst) so the card doesn't grow a line once it loads. */}
                  <Text
                    style={[styles.busCloudSubtitle, !selectedBusPopup?.driverName && { opacity: 0 }]}
                    numberOfLines={1}
                  >
                    Driver: {selectedBusPopup?.driverName ?? '…'}
                  </Text>
                </View>
                <TouchableOpacity
                  onPress={closeSelectedBus}
                  hitSlop={{ top: 8, right: 8, bottom: 8, left: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel="Close bus info"
                >
                  <Icon name="close" size={18} color={GRAY_400} />
                </TouchableOpacity>
              </View>

              {/* Status chips: the two things a rider decides on — how soon,
                  and is there room. A break replaces both. */}
              {(loc.onBreak || etaChipText || loc.occupancy) ? (
              <View style={styles.busChipRow}>
                {loc.onBreak ? (
                  <View style={[styles.busChip, styles.busChipBreak]}>
                    <Icon name="free-breakfast" size={15} color={WARNING_TEXT} />
                    <Text style={[styles.busChipText, { color: WARNING_TEXT }]}>
                      {loc.breakEndsAtMs && loc.breakEndsAtMs > Date.now()
                        ? `On break · back in ~${Math.max(1, Math.round((loc.breakEndsAtMs - Date.now()) / 60_000))} min`
                        : 'On break · back shortly'}
                    </Text>
                  </View>
                ) : (
                  <>
                    {etaChipText ? (
                      <View style={[styles.busChip, { backgroundColor: busCardColor + '1A' }]}>
                        <Icon name="schedule" size={15} color={busCardColor} />
                        <Text style={[styles.busChipText, { color: busCardColor }]}>
                          {etaChipText}
                        </Text>
                      </View>
                    ) : null}
                    {loc.occupancy ? (
                      <View style={[
                        styles.busChip,
                        loc.occupancy === 'open' && styles.busChipOpen,
                        loc.occupancy === 'filling' && styles.busChipFilling,
                        loc.occupancy === 'full' && styles.busChipFull,
                      ]}>
                        <Icon
                          name={loc.occupancy === 'full' ? 'block' : 'event-seat'}
                          size={15}
                          color={loc.occupancy === 'open' ? PRIMARY_COLOR : loc.occupancy === 'filling' ? WARNING_COLOR : DANGER_COLOR}
                        />
                        <Text style={[
                          styles.busChipText,
                          loc.occupancy === 'open' && styles.busCloudOccupancyOpen,
                          loc.occupancy === 'filling' && styles.busCloudOccupancyFilling,
                          loc.occupancy === 'full' && styles.busCloudOccupancyFull,
                        ]}>
                          {loc.occupancy === 'open' ? 'Seats available'
                            : loc.occupancy === 'filling' ? 'Filling up'
                            : 'Bus full'}
                        </Text>
                      </View>
                    ) : null}
                  </>
                )}
              </View>
              ) : null}

              {/* During a ride the bottom card already tracks the rider's
                  stop, so the bus card shrinks to one line and leaves room
                  for the map. Otherwise it shows the full stop timeline. */}
              {rideActive && selectedBusRoute?.progress ? (
                compactBusLine(selectedBusRoute.progress.atStop, selectedBusRoute.progress.upcoming) ? (
                  <View style={styles.busNearRow}>
                    <Icon name="directions-bus" size={16} color={busCardColor} />
                    <Text style={[styles.busCloudStop, { flexShrink: 1 }]} numberOfLines={1}>
                      {compactBusLine(selectedBusRoute.progress.atStop, selectedBusRoute.progress.upcoming)}
                    </Text>
                  </View>
                ) : null
              ) : selectedBusRoute?.progress ? (
                <BusRouteTimeline
                  atStop={selectedBusRoute.progress.atStop}
                  upcoming={selectedBusRoute.progress.upcoming}
                  color={busCardColor}
                  highlightStop={waitingStop?.name ?? null}
                />
              ) : selectedBusRoute?.nearStop ? (
                <View style={styles.busNearRow}>
                  <Icon name="place" size={16} color={busCardColor} />
                  <Text style={styles.busCloudStop}>{selectedBusRoute.nearStop}</Text>
                </View>
              ) : null}

              <View style={styles.busCloudFooter}>
                <Text style={styles.busCloudUpdated} numberOfLines={1}>
                  {selectedBusRoute?.runsUntil ?? ''}
                </Text>
                <Text style={styles.busCloudUpdated}>
                  Updated {selectedBusPopup?.lastSeenText ?? formatLastSeen(loc.secondsAgo)}
                </Text>
              </View>
            </View>
          </Animated.View>
        );
      })()}

      <Animated.View
        onLayout={(e) => setBottomCardHeight(e.nativeEvent.layout.height)}
        style={[
          styles.bottomCard,
          {
            transform: [{ translateY: rideCard.anim.interpolate({ inputRange: [0, 1], outputRange: [300, 0] }) }],
            opacity: rideCard.anim,
          },
        ]}
      >
        {rideCardRequest ? (
          <>
            <View style={styles.cardHandle} />

            <View style={styles.cardRow}>
              {rideCardRequest.stop?.name ? (
                <Text style={styles.cardStopName}>{rideCardRequest.stop.name}</Text>
              ) : null}
              <Animated.View style={rideStatusFade}>
                <View style={[
                  styles.cardBadge,
                  rideCardRequest.status === 'completed'
                    ? styles.cardBadgeDone
                    : rideCardRequest.status === 'awaiting_confirmation'
                      ? styles.cardBadgeConfirming
                      : rideCardRequest.status === 'cancelled'
                        ? styles.cardBadgeExpired
                        : styles.cardBadgeActive,
                ]}>
                  <Text style={styles.cardBadgeText}>
                    {rideCardRequest.status === 'cancelled'
                      ? (rideCardRequest.cancelledReason === 'ttl_expired_15m' ? 'Expired' : 'Cancelled')
                      : rideCardRequest.status === 'completed'
                        ? 'Completed'
                        : rideCardRequest.status === 'awaiting_confirmation'
                          ? 'Confirming…'
                          : 'Active'}
                  </Text>
                </View>
              </Animated.View>
            </View>

            {(() => {
              // The request's own route — a terminal shared by several routes
              // would otherwise show whichever route lists it first.
              const stopId = rideCardRequest.stop?.id ?? rideCardRequest.stopId;
              const reqRoute = orgRoutes.find((r) => r.id === rideCardRequest.routeId && r.stopIds.includes(stopId));
              const info = reqRoute
                ? { routeName: reqRoute.name, position: reqRoute.stopIds.indexOf(stopId) + 1, totalStops: reqRoute.stopIds.length }
                : routeStopMap.get(stopId);
              if (!info) return null;
              return (
                <Text style={styles.cardRouteMeta}>
                  Stop {info.position} of {info.totalStops} · {info.routeName}
                </Text>
              );
            })()}

            <Animated.View style={rideStatusFade}>
              <Text style={styles.cardSubtitle}>
                {rideCardRequest.status === 'cancelled'
                  ? rideCardRequest.cancelledReason === 'driver_offline'
                    ? 'Your driver went offline. Tap dismiss to start a new request.'
                    : rideCardRequest.cancelledReason === 'driver_on_break'
                      ? 'Your driver is on a break. Tap dismiss to start a new request.'
                      : rideCardRequest.cancelledReason === 'no_buses_online'
                        ? 'No buses are currently online. Service has ended for now.'
                        : 'The request timed out after 15 minutes.'
                  : rideCardRequest.status === 'completed'
                    ? 'The bus has passed this stop.'
                    : rideCardRequest.status === 'awaiting_confirmation'
                      ? rideCardRequest.completedReason === 'proximity_drive_by'
                        ? 'The bus just left your stop — tap to confirm your pickup.'
                        : 'The driver recorded a boarding — tap to confirm your pickup.'
                      : role === 'parent'
                        ? `${rideCardRequest.childName ? `${rideCardRequest.childName}'s` : "Your child's"} stop is confirmed. The bus will pick them up.`
                        : 'Your stop is confirmed. The bus will pick you up.'}
              </Text>
            </Animated.View>

            {(eta || stopsBefore !== null) && (
              <View style={styles.cardInfoRow}>
                {eta ? <Text style={[styles.etaText, { color: primaryColor }]}>{eta} away</Text> : null}
                {eta && stopsBefore !== null ? <Text style={styles.cardInfoDot}> · </Text> : null}
                {stopsBefore !== null ? (
                  <Text style={styles.cardInfoMeta}>{stopsBefore} stop{stopsBefore !== 1 ? 's' : ''} before you</Text>
                ) : null}
              </View>
            )}

            {ttlCountdown && (
              <View style={[styles.cardInfoRow, { marginTop: 2 }]}>
                <Icon name="timer" size={13} color={GRAY_400} />
                <Text style={[styles.cardInfoMeta, { marginLeft: 4 }]}>{ttlCountdown}</Text>
              </View>
            )}

            {/* Confirm pickup button */}
            {rideCardRequest.status === 'awaiting_confirmation' && (
              <TouchableOpacity
                style={[styles.confirmPickupBtn, { backgroundColor: primaryColor }]}
                onPress={() => setShowPickupConfirm(true)}
              >
                <Icon name="directions-bus" size={16} color={WHITE} />
                <Text style={styles.confirmPickupBtnText}>Confirm pickup</Text>
              </TouchableOpacity>
            )}

            {/* Dismiss button for terminal states */}
            {(rideCardRequest.status === 'completed' || rideCardRequest.status === 'cancelled') && (
              <TouchableOpacity
                style={styles.dismissButton}
                onPress={() => setDismissedRequestId(rideCardRequest.id)}
              >
                <Text style={styles.dismissButtonText}>Dismiss</Text>
              </TouchableOpacity>
            )}

            {rideCardRequest.studentUid === studentUid && (rideCardRequest.status === 'accepted' || rideCardRequest.status === 'pending') && (
              <TouchableOpacity
                style={styles.cancelButton}
                onPress={() => setConfirmSheet({ type: 'cancelRequest' })}
              >
                <Text style={styles.cancelButtonText}>Cancel Request</Text>
              </TouchableOpacity>
            )}
          </>
        ) : (
          <Text style={styles.noRideText}>No active stop</Text>
        )}
      </Animated.View>

      {/* Route picker for the "Now watching" filter: All routes, or any mix of routes. */}
      {/* BottomSheet fades the backdrop and springs the sheet up, like the
          app's other sheets (a plain sliding Modal dragged the backdrop up too). */}
      <BottomSheet
        visible={showRoutePicker}
        onClose={() => setShowRoutePicker(false)}
        sheetStyle={{ ...styles.childPickerSheet, paddingBottom: Math.max(40, insets.bottom + 16) }}
      >
        <Text style={styles.childPickerTitle}>Which routes do you want to watch?</Text>
        <Text style={styles.routePickerHint}>Pick one or more. Other routes' stops and buses are hidden.</Text>
        <ScrollView style={{ maxHeight: 360 }}>
          <TouchableOpacity
            style={[styles.childPickerRow, watchedRouteIds.length === 0 && { backgroundColor: `${primaryColor}12` }]}
            onPress={() => { watchRoutes([]); setSelectedStopCardId(null); }}
            accessibilityRole="radio"
            accessibilityState={{ selected: watchedRouteIds.length === 0 }}
          >
            <View style={[styles.childPickerAvatar, { backgroundColor: GRAY_100 }]}>
              <Icon name="layers" size={18} color={GRAY_700} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.childPickerName}>All routes</Text>
              <Text style={styles.childPickerGrade}>Every route, stop and bus</Text>
            </View>
            {watchedRouteIds.length === 0 && <Icon name="check" size={20} color={primaryColor} />}
          </TouchableOpacity>
          {orgRoutes.map((r) => {
            const checked = watchedRouteIds.includes(r.id);
            const dotColor = r.color ?? primaryColor;
            return (
              <TouchableOpacity
                key={r.id}
                style={[styles.childPickerRow, checked && { backgroundColor: `${dotColor}12` }]}
                onPress={() => {
                  watchRoutes(toggleWatchedRoute(watchedRouteIds, r.id));
                  setSelectedStopCardId(null);
                }}
                accessibilityRole="checkbox"
                accessibilityState={{ checked }}
              >
                <View style={[styles.childPickerAvatar, { backgroundColor: `${dotColor}22` }]}>
                  <View style={[styles.routePickerSwatch, { backgroundColor: dotColor }]} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.childPickerName}>{r.name}</Text>
                  <Text style={styles.childPickerGrade}>
                    {`${r.stopIds.length} stop${r.stopIds.length === 1 ? '' : 's'}${isRouteActive(r, new Date(), org?.timezone) ? ' · running now' : ''}`}
                  </Text>
                </View>
                <Icon
                  name={checked ? 'check-box' : 'check-box-outline-blank'}
                  size={22}
                  color={checked ? dotColor : GRAY_400}
                />
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <TouchableOpacity
          style={[styles.routePickerDone, { backgroundColor: primaryColor }]}
          onPress={() => setShowRoutePicker(false)}
          accessibilityRole="button"
        >
          <Text style={styles.routePickerDoneText}>Done</Text>
        </TouchableOpacity>
      </BottomSheet>

      {/* Child picker — shown when parent has multiple children */}
      <BottomSheet
        visible={showChildPicker}
        onClose={() => {
          pendingChildRequestRef.current = null;
          setShowChildPicker(false);
        }}
        sheetStyle={styles.childPickerSheet}
      >
        <Text style={styles.childPickerTitle}>Who is this stop for?</Text>
        {childProfiles.map((child) => (
          <TouchableOpacity
            key={child.id}
            style={[styles.childPickerRow, selectedChild?.id === child.id && { backgroundColor: `${primaryColor}12` }]}
            onPress={() => {
              setSelectedChild(child);
              setShowChildPicker(false);
              const pendingEntry = pendingChildRequestRef.current;
              pendingChildRequestRef.current = null;
              if (pendingEntry) void handleRequest(pendingEntry, child);
            }}
          >
            <View style={[styles.childPickerAvatar, { backgroundColor: `${primaryColor}22` }]}>
              <Icon name="person" size={18} color={primaryColor} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.childPickerName}>{child.name}</Text>
              {child.grade ? <Text style={styles.childPickerGrade}>{child.grade}</Text> : null}
            </View>
            {selectedChild?.id === child.id && <Icon name="check" size={20} color={primaryColor} />}
          </TouchableOpacity>
        ))}
      </BottomSheet>

      {/* Pickup confirmation + feedback modal */}
      {showPickupConfirm && request && orgId && studentUid && (
        <PickupConfirmModal
          visible={showPickupConfirm}
          requestId={requestId!}
          orgId={orgId}
          studentUid={studentUid}
          stopName={request.stop?.name ?? 'your stop'}
          childName={role === 'parent' ? request.childName ?? null : null}
          driveBy={request.completedReason === 'proximity_drive_by'}
          primaryColor={primaryColor}
          onDone={() => setShowPickupConfirm(false)}
        />
      )}

      <ConfirmSheet
        visible={!!confirmSheet}
        primaryColor={primaryColor}
        icon={confirmSheet?.type === 'cancelRequest' ? 'cancel' : 'directions-bus'}
        title={confirmSheet?.type === 'cancelRequest' ? 'Cancel request?' : 'Request pickup'}
        message={
          confirmSheet?.type === 'cancelRequest'
            ? 'Are you sure you want to cancel your stop request?'
            : confirmSheet?.type === 'request'
              ? `Request a pickup${role === 'parent' && selectedChild ? ` for ${selectedChild.name}` : ''} at ${confirmSheet.entry.stop.name}${confirmSheet.entry.routeName ? ` · ${confirmSheet.entry.routeName}` : ''}?`
              : undefined
        }
        confirmLabel={confirmSheet?.type === 'cancelRequest' ? 'Cancel request' : 'Request'}
        cancelLabel={confirmSheet?.type === 'cancelRequest' ? 'Keep it' : 'Cancel'}
        destructive={confirmSheet?.type === 'cancelRequest'}
        onConfirm={handleConfirmSheetConfirm}
        onCancel={() => setConfirmSheet(null)}
      />

    </SafeAreaView>
  );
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

const styles = StyleSheet.create({
  map: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  notReadyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: BACKGROUND_COLOR,
    padding: 40,
  },
  notReadyTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: TEXT_PRIMARY,
    marginBottom: 12,
    textAlign: 'center',
  },
  notReadyBody: {
    fontSize: 15,
    color: TEXT_SECONDARY,
    textAlign: 'center',
    lineHeight: 22,
  },

  searchContainer: {
    position: 'absolute',
    left: 20,
    right: 20,
    height: 50,
    borderRadius: 25,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: BACKGROUND_COLOR,
    paddingHorizontal: 16,
    borderWidth: 1.5,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 6,
    elevation: 5,
    zIndex: 100,
  },
  tipContainer: { position: 'absolute', left: 20, right: 20, zIndex: 90 },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    maxWidth: '100%',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: borderRadius.xl,
    paddingHorizontal: 12,
    paddingVertical: 7,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.12,
    shadowRadius: 4,
    elevation: 3,
  },
  statusPillText: { fontSize: 13, fontWeight: '600', color: GRAY_700, flexShrink: 1 },
  fabWrapBottomRight: {
    position: 'absolute',
    right: 14,
    zIndex: 120,
    alignItems: 'flex-end',
    maxWidth: '60%',
  },
  watchingFab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 44,
    maxWidth: '100%',
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1.5,
    backgroundColor: WHITE,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 6,
  },
  watchingDots: { flexDirection: 'row', gap: 3 },
  watchingDot: { width: 10, height: 10, borderRadius: 5 },
  watchingName: { fontSize: 14, fontWeight: '700', color: GRAY_900, flexShrink: 1 },
  routePickerSwatch: { width: 16, height: 16, borderRadius: 8 },
  routePickerHint: { fontSize: 13, color: GRAY_500, textAlign: 'center', marginTop: -6, marginBottom: 10 },
  routePickerDone: { marginTop: 12, borderRadius: borderRadius.md, paddingVertical: 13, alignItems: 'center' },
  routePickerDoneText: { color: WHITE, fontSize: 15, fontWeight: '700' },
  tipClose: { position: 'absolute', top: 10, right: 10, padding: 4 },
  busCountDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: PRIMARY_COLOR,
    marginRight: 5,
  },
  searchText: { flex: 1, fontSize: 15, fontWeight: '500', color: GRAY_700 },
  searchContainerOffline: { backgroundColor: GRAY_100 },
  searchTextOffline: { color: GRAY_400 },
  overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.3)', zIndex: 99 },
  transparentOverlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'transparent', zIndex: 99 },
  // Full-screen, touch-transparent layer that fades a top-of-map control in
  // and out; it takes the control's zIndex/elevation so stacking is unchanged.
  chromeLayer: { ...StyleSheet.absoluteFillObject },

  locationListContainer: {
    position: 'absolute',
    left: 20,
    right: 20,
    backgroundColor: BACKGROUND_COLOR,
    borderRadius: borderRadius.md,
    maxHeight: 250,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 5,
    elevation: 8,
  },
  locationItem: {
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: GRAY_100,
  },
  locationText: { fontSize: 16, color: GRAY_800 },
  locationRouteMeta: { fontSize: 12, color: GRAY_400, marginTop: 2 },
  locationTextClosed: { color: GRAY_400 },
  locationRouteMetaClosed: { fontSize: 12, color: WARNING_TEXT, marginTop: 2 },

  pastDueBanner: {
    position: 'absolute',
    left: 20,
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: WARNING_BG_STRONG,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: WARNING_BORDER,
    paddingVertical: 8,
    paddingHorizontal: 12,
    zIndex: 201,
    maxWidth: '88%',
  },
  pastDueBannerText: {
    fontSize: 13,
    color: WARNING_DARK,
    fontWeight: '500',
    flex: 1,
    flexWrap: 'wrap',
  },
  locationDeniedBanner: {
    position: 'absolute',
    left: 20,
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(17,18,20,0.88)',
    borderRadius: borderRadius.md,
    paddingVertical: 10,
    paddingHorizontal: 14,
    zIndex: 200,
  },
  locationDeniedText: {
    color: WHITE,
    fontSize: 14,
    fontWeight: '500',
    flex: 1,
  },
  locationDeniedBtn: {
    backgroundColor: WHITE,
    borderRadius: borderRadius.sm,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  locationDeniedBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: GRAY_900,
  },
  fabWrapBottomLeft: {
    position: 'absolute',
    left: 14,
    zIndex: 120,
    alignItems: 'flex-start',
    gap: 10,
  },
  fab: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: WHITE,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 6,
  },
  fabPrimary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: 22,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 7,
  },
  fabPrimaryText: { color: WHITE, fontWeight: '700', fontSize: 14 },
  // Ride button while the map is following the ride (see rideFollowing).
  fabPrimaryQuiet: { backgroundColor: WHITE, borderWidth: 1.5, shadowOpacity: 0.12, elevation: 6 },
  fabPrimaryQuietText: { color: GRAY_900 },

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
  cardHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: GRAY_300,
    alignSelf: 'center',
    marginBottom: 14,
  },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  cardStopName: { fontSize: 20, fontWeight: '700', color: GRAY_900, flex: 1, marginRight: 10 },
  cardBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: borderRadius.xl,
  },
  cardBadgeActive: { backgroundColor: SUCCESS_BG },
  cardBadgeDone: { backgroundColor: GRAY_200 },
  cardBadgeExpired: { backgroundColor: DANGER_BG_STRONG },
  cardBadgeConfirming: { backgroundColor: WARNING_BG_STRONG },
  cardBadgeText: { fontSize: 12, fontWeight: '600', color: GRAY_900 },
  cardTitle: { fontSize: 18, fontWeight: '600', marginBottom: 6 },
  cardSubtitle: { fontSize: 14, color: GRAY_700, marginBottom: 4 },
  cardRouteMeta: { fontSize: 12, color: GRAY_400, marginBottom: 4 },
  cardInfoRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6, marginBottom: 4 },
  etaText: { fontSize: 15, fontWeight: '700' },
  cardInfoDot: { fontSize: 14, color: GRAY_400 },
  cardInfoMeta: { fontSize: 14, color: GRAY_500 },
  cancelButton: {
    borderWidth: 1.5,
    borderColor: DANGER_COLOR,
    borderRadius: borderRadius.sm,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 14,
  },
  cancelButtonText: { color: DANGER_COLOR, fontSize: 15, fontWeight: '600' },
  confirmPickupBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 14,
    paddingVertical: 12,
    borderRadius: borderRadius.md,
  },
  confirmPickupBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: WHITE,
  },
  dismissButton: {
    borderWidth: 1.5,
    borderColor: GRAY_300,
    borderRadius: borderRadius.sm,
    paddingVertical: 12,
    alignItems: 'center',
    marginTop: 14,
  },
  dismissButtonText: { color: GRAY_500, fontSize: 15, fontWeight: '600' },
  noRideText: { fontSize: 16, color: GRAY_500, textAlign: 'center' },
  childPickerSheet: {
    backgroundColor: WHITE,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 24,
    paddingBottom: 40,
    gap: 4,
  },
  childPickerTitle: { fontSize: 16, fontWeight: '700', color: GRAY_900, marginBottom: 12, textAlign: 'center' },
  childPickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: borderRadius.md,
  },
  childPickerAvatar: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  childPickerName: { fontSize: 15, fontWeight: '600', color: GRAY_900 },
  childPickerGrade: { fontSize: 12, color: GRAY_500, marginTop: 1 },

  busInfoCardWrap: {
    position: 'absolute',
    left: 20,
    right: 20,
    zIndex: 100,
  },
  busMarkerWrap: {
    alignItems: 'center',
  },
  busBadgeSlot: {
    height: 24,
    justifyContent: 'center',
  },
  busCloudInner: {
    width: '100%',
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: 18,
    paddingVertical: 13,
    paddingHorizontal: 16,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 8,
  },
  busCloudHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  busCloudTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: GRAY_900,
    flex: 1,
  },
  busCloudMuted: {
    fontSize: 14,
    color: GRAY_500,
    fontWeight: '600',
    marginBottom: 4,
  },
  busCloudOccupancyOpen: { color: PRIMARY_COLOR },
  stopCardBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 10,
    paddingVertical: 11,
    borderRadius: borderRadius.md,
  },
  stopCardBtnText: { color: WHITE, fontWeight: '700', fontSize: 15 },
  busCloudSubtitle: { fontSize: 13, color: GRAY_500, fontWeight: '600', marginTop: 1 },
  busCloudStop: { fontSize: 15, color: GRAY_900, fontWeight: '700', marginBottom: 3 },
  busCloudFooter: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  busCloudUpdated: { fontSize: 12, color: GRAY_400, fontWeight: '500' },
  busCloudOccupancyFilling: { color: WARNING_COLOR },
  busCloudOccupancyFull: { color: DANGER_COLOR },
  busTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  busRouteDot: { width: 10, height: 10, borderRadius: 5 },
  busChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 8 },
  busChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 5,
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: GRAY_100,
  },
  busChipText: { fontSize: 13, fontWeight: '700', color: GRAY_700 },
  busChipBreak: { backgroundColor: WARNING_BG_STRONG },
  busChipOpen: { backgroundColor: PRIMARY_COLOR + '1A' },
  busChipFilling: { backgroundColor: WARNING_BG_STRONG },
  busChipFull: { backgroundColor: DANGER_COLOR + '1A' },
  busNearRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
  parentCtaCard: {
    position: 'absolute',
    left: 20,
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: 14,
    padding: 14,
    zIndex: 90,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 6,
    elevation: 4,
  },
  parentCtaTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: GRAY_900,
    marginBottom: 2,
  },
  parentCtaBody: {
    fontSize: 12,
    color: GRAY_500,
    lineHeight: 17,
  },
  activeChildPill: {
    position: 'absolute',
    left: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.96)',
    borderRadius: borderRadius.xl,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1.5,
    zIndex: 90,
    shadowColor: BLACK,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 3,
  },
  activeChildDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  activeChildText: {
    fontSize: 13,
    fontWeight: '700',
  },
  busIconWrap: { width: 70, height: 70, alignItems: 'center', justifyContent: 'center' },
  busCountBadge: {
    position: 'absolute',
    top: 12,
    right: 12,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: WHITE,
  },
  busCountBadgeText: { color: WHITE, fontSize: 11, fontWeight: '800' },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: GRAY_100,
  },
  groupRowTitle: { fontSize: 15, fontWeight: '700', color: GRAY_900 },
  groupRowSub: { fontSize: 13, color: GRAY_500, marginTop: 1 },
  etaBadge: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderWidth: 1.5,
    borderColor: WHITE,
  },
  etaBadgeText: { fontSize: 11, fontWeight: '800', color: WHITE },
  onBreakBadge: {
    backgroundColor: WARNING_BG_STRONG,
    borderWidth: 1,
    borderColor: WARNING_ACCENT,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  onBreakBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: WARNING_DARK,
  },
  lateUpdateBadge: {
    backgroundColor: WHITE,
    borderWidth: 1,
    borderColor: GRAY_300,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  lateUpdateBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    color: GRAY_600,
  },
});
