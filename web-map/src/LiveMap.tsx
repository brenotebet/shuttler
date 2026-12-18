// The Google map: route lines, stop pins and live bus markers.
//
// Bus markers are moved imperatively in a requestAnimationFrame loop so they
// glide between updates like in the app (same math: src/utils/busMotion.ts)
// without re-rendering React on every frame.

import { useEffect, useMemo, useRef } from 'react';
import { APIProvider, Map, useMap, useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  continuousRotation,
  nextHeading,
  polledGlideDurationMs,
  shouldJumpToPosition,
  type LatLng,
} from '@shared/utils/busMotion';
import { GOOGLE_MAPS_API_KEY, GOOGLE_MAPS_MAP_ID, POLL_INTERVAL_MS } from './config';
import type { PublicBus, PublicOrgConfig, PublicRoute } from './types';

/** A bus that hasn't updated for this long is drawn faded (matches the app's freshness window). */
const STALE_AFTER_SECONDS = 90;

type Props = {
  org: PublicOrgConfig;
  buses: PublicBus[];
  orgColor: string;
  /** Server time minus local time, so bus ages don't depend on the viewer's clock. */
  clockOffsetMs: number;
  embedded: boolean;
};

export function routeColor(route: PublicRoute | undefined, orgColor: string): string {
  return route?.color ?? orgColor;
}

export default function LiveMap(props: Props) {
  const { org, embedded } = props;
  const initialCenter = org.mapCenter ?? org.stops[0] ?? { latitude: 39.5, longitude: -98.35 };
  return (
    <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={['marker', 'geometry']}>
      <Map
        mapId={GOOGLE_MAPS_MAP_ID}
        defaultCenter={{ lat: initialCenter.latitude, lng: initialCenter.longitude }}
        defaultZoom={org.mapCenter || org.stops.length ? 16 : 4}
        gestureHandling={embedded ? 'cooperative' : 'greedy'}
        disableDefaultUI
        zoomControl
        clickableIcons={false}
        style={{ width: '100%', height: '100%' }}
      >
        <FitToOrg org={org} />
        <RouteLines routes={org.routes} orgColor={props.orgColor} />
        <StopMarkers org={org} orgColor={props.orgColor} />
        <BusMarkers {...props} />
      </Map>
    </APIProvider>
  );
}

/** Frame the org's service area once per org. */
function FitToOrg({ org }: { org: PublicOrgConfig }) {
  const map = useMap();
  const fittedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!map || fittedFor.current === org.slug) return;
    fittedFor.current = org.slug;
    const box = org.mapBoundingBox;
    if (box) {
      map.fitBounds(
        { north: box.ne.latitude, east: box.ne.longitude, south: box.sw.latitude, west: box.sw.longitude },
        24,
      );
      return;
    }
    if (org.stops.length >= 2) {
      const bounds = new google.maps.LatLngBounds();
      org.stops.forEach((s) => bounds.extend({ lat: s.latitude, lng: s.longitude }));
      map.fitBounds(bounds, 48);
    }
  }, [map, org]);

  return null;
}

function RouteLines({ routes, orgColor }: { routes: PublicRoute[]; orgColor: string }) {
  const map = useMap();
  const geometry = useMapsLibrary('geometry');

  useEffect(() => {
    if (!map || !geometry) return;
    const lines = routes
      .filter((r) => r.path)
      .map((r) => {
        let path: google.maps.LatLng[] = [];
        try {
          path = geometry.encoding.decodePath(r.path!);
        } catch {
          return null;
        }
        return new google.maps.Polyline({
          map,
          path,
          strokeColor: routeColor(r, orgColor),
          strokeOpacity: 0.75,
          strokeWeight: 5,
          clickable: false,
          zIndex: 1,
        });
      });
    return () => lines.forEach((l) => l?.setMap(null));
  }, [map, geometry, routes, orgColor]);

  return null;
}

function StopMarkers({ org, orgColor }: { org: PublicOrgConfig; orgColor: string }) {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');

  useEffect(() => {
    if (!map || !markerLib) return;
    const info = new google.maps.InfoWindow();
    const markers = org.stops.map((stop) => {
      const route = org.routes.find((r) => r.stopIds.includes(stop.id));
      const pin = document.createElement('div');
      pin.className = 'stop-pin';
      pin.style.setProperty('--pin-color', routeColor(route, orgColor));
      pin.setAttribute('aria-label', stop.name);

      const marker = new markerLib.AdvancedMarkerElement({
        map,
        position: { lat: stop.latitude, lng: stop.longitude },
        content: pin,
        title: stop.name,
        zIndex: 10,
        gmpClickable: true,
      });
      marker.addListener('click', () => {
        const label = document.createElement('div');
        label.className = 'info-label';
        label.textContent = stop.name;
        info.setContent(label);
        info.open({ map, anchor: marker });
      });
      return marker;
    });
    return () => {
      info.close();
      markers.forEach((m) => { m.map = null; });
    };
  }, [map, markerLib, org, orgColor]);

  return null;
}

type BusAnim = {
  marker: google.maps.marker.AdvancedMarkerElement;
  body: HTMLDivElement;
  arrow: HTMLDivElement;
  from: LatLng;
  to: LatLng;
  startMs: number;
  durationMs: number;
  heading: number | null;
  /** Arrow rotation as drawn, unwrapped so the CSS turn takes the short way (see continuousRotation). */
  rotation: number | null;
  lastUpdateMs: number;
};

const BUS_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 16c0 .88.39 1.67 1 2.22V20a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1h8v1a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10Zm3.5 1a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm9 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM18 11H6V6h12v5Z"/></svg>';

function lerp(a: LatLng, b: LatLng, t: number): LatLng {
  return { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
}

function currentPosition(anim: BusAnim, nowMs: number): LatLng {
  const t = anim.durationMs > 0 ? Math.min(1, (nowMs - anim.startMs) / anim.durationMs) : 1;
  return lerp(anim.from, anim.to, t);
}

function BusMarkers({ org, buses, orgColor, clockOffsetMs }: Props) {
  const map = useMap();
  const markerLib = useMapsLibrary('marker');
  const anims = useRef(new globalThis.Map<string, BusAnim>());

  const routesById = useMemo(() => {
    const byId = new globalThis.Map<string, PublicRoute>();
    org.routes.forEach((r) => byId.set(r.id, r));
    return byId;
  }, [org.routes]);

  // Apply each poll: retarget existing markers, add new ones, drop gone ones.
  useEffect(() => {
    if (!map || !markerLib) return;
    const nowMs = performance.now();
    const seen = new Set<string>();

    for (const bus of buses) {
      seen.add(bus.id);
      const to = { latitude: bus.latitude, longitude: bus.longitude };
      const route = bus.routeId ? routesById.get(bus.routeId) : undefined;
      const color = routeColor(route, orgColor);
      const ageSeconds = (Date.now() + clockOffsetMs - bus.updatedAtMs) / 1000;
      let anim = anims.current.get(bus.id);

      if (!anim) {
        const body = document.createElement('div');
        body.className = 'bus-marker';
        const arrow = document.createElement('div');
        arrow.className = 'bus-heading';
        const icon = document.createElement('div');
        icon.className = 'bus-body';
        icon.innerHTML = BUS_ICON_SVG;
        body.append(arrow, icon);
        const marker = new markerLib.AdvancedMarkerElement({
          map,
          position: { lat: to.latitude, lng: to.longitude },
          content: body,
          zIndex: 100,
        });
        anim = { marker, body, arrow, from: to, to, startMs: nowMs, durationMs: 0, heading: null, rotation: null, lastUpdateMs: bus.updatedAtMs };
        anims.current.set(bus.id, anim);
      } else if (bus.updatedAtMs !== anim.lastUpdateMs) {
        const from = currentPosition(anim, nowMs);
        anim.heading = nextHeading(anim.heading, anim.to, to);
        if (anim.heading !== null) anim.rotation = continuousRotation(anim.rotation, anim.heading);
        const jump = shouldJumpToPosition(anim.lastUpdateMs, bus.updatedAtMs, anim.to, to);
        anim.from = jump ? to : from;
        anim.to = to;
        anim.startMs = nowMs;
        // Glide over the poll cadence, not just the driver's write gap, so the
        // bus doesn't stop between polls (see polledGlideDurationMs).
        anim.durationMs = jump ? 0 : polledGlideDurationMs(anim.lastUpdateMs, bus.updatedAtMs, POLL_INTERVAL_MS);
        anim.lastUpdateMs = bus.updatedAtMs;
      }

      anim.body.style.setProperty('--bus-color', color);
      anim.body.classList.toggle('is-stale', ageSeconds > STALE_AFTER_SECONDS);
      anim.body.classList.toggle('is-break', bus.onBreak);
      anim.arrow.style.display = anim.heading === null ? 'none' : '';
      anim.arrow.style.transform = `rotate(${anim.rotation ?? 0}deg)`;
      anim.marker.title = route ? `${route.name} shuttle` : 'Shuttle';
    }

    for (const [id, anim] of anims.current) {
      if (!seen.has(id)) {
        anim.marker.map = null;
        anims.current.delete(id);
      }
    }
  }, [map, markerLib, buses, routesById, orgColor, clockOffsetMs]);

  // Glide loop: only moves markers that are mid-glide.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const nowMs = performance.now();
      for (const anim of anims.current.values()) {
        if (anim.durationMs === 0 || nowMs - anim.startMs > anim.durationMs + 50) {
          const p = anim.to;
          const pos = anim.marker.position as google.maps.LatLngLiteral | null;
          if (!pos || pos.lat !== p.latitude || pos.lng !== p.longitude) {
            anim.marker.position = { lat: p.latitude, lng: p.longitude };
          }
          continue;
        }
        const p = currentPosition(anim, nowMs);
        anim.marker.position = { lat: p.latitude, lng: p.longitude };
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  // Remove every marker when the map goes away.
  useEffect(() => {
    const current = anims.current;
    return () => {
      for (const anim of current.values()) anim.marker.map = null;
      current.clear();
    };
  }, []);

  return null;
}
