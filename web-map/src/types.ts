// Response of GET /public/live/:slug. Mirrors backend/publicMap.ts — keep in sync.

export type LatLng = { latitude: number; longitude: number };

export type PublicStop = { id: string; name: string; latitude: number; longitude: number };

export type PublicRoute = {
  id: string;
  name: string;
  stopIds: string[];
  color: string | null;
  path: string | null;
};

export type PublicOrgConfig = {
  slug: string;
  name: string;
  logoUrl: string | null;
  primaryColor: string | null;
  timezone: string | null;
  mapCenter: LatLng | null;
  mapBoundingBox: { ne: LatLng; sw: LatLng } | null;
  stops: PublicStop[];
  routes: PublicRoute[];
};

export type PublicBus = {
  id: string;
  latitude: number;
  longitude: number;
  routeId: string | null;
  occupancy: 'open' | 'filling' | 'full' | null;
  onBreak: boolean;
  updatedAtMs: number;
};

export type PublicLiveResponse = {
  org: PublicOrgConfig;
  buses: PublicBus[];
  serverTimeMs: number;
};
