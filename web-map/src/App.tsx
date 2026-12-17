import { useEffect, useMemo, useState } from 'react';
import LiveMap, { routeColor } from './LiveMap';
import { useLiveMap } from './useLiveMap';
import { formatAgo, occupancyLabel, slugFromPath } from './format';
import { APP_STORE_URL, DEFAULT_ORG_COLOR, GOOGLE_MAPS_API_KEY, PLAY_STORE_URL } from './config';
import type { PublicLiveResponse } from './types';

const embedded = new URLSearchParams(window.location.search).get('embed') === '1';

export default function App() {
  const slug = slugFromPath(window.location.pathname);
  if (!slug) return <Landing />;
  return <OrgLiveMap slug={slug} />;
}

function OrgLiveMap({ slug }: { slug: string }) {
  const state = useLiveMap(slug);

  useEffect(() => {
    if (state.status === 'ready') document.title = `${state.data.org.name} live shuttle map · Shuttler`;
  }, [state]);

  if (state.status === 'loading') return <Centered><div className="spinner" role="status" aria-label="Loading" /></Centered>;
  if (state.status === 'not_found') {
    return (
      <Centered>
        <h1>This live map isn't available</h1>
        <p>The link may be wrong, or this organization hasn't turned on its public map.</p>
        <a className="button" href="https://shuttler.net">Go to shuttler.net</a>
      </Centered>
    );
  }
  if (state.status === 'error') {
    return (
      <Centered>
        <h1>Can't reach the live map</h1>
        <p>Check your connection. We'll keep trying.</p>
      </Centered>
    );
  }
  return <ReadyMap data={state.data} receivedAtMs={state.receivedAtMs} reconnecting={state.reconnecting} />;
}

function ReadyMap({ data, receivedAtMs, reconnecting }: { data: PublicLiveResponse; receivedAtMs: number; reconnecting: boolean }) {
  const { org, buses } = data;
  const orgColor = org.primaryColor ?? DEFAULT_ORG_COLOR;
  const clockOffsetMs = data.serverTimeMs - receivedAtMs;
  const [, setTick] = useState(0);

  // Keep "updated 12s ago" moving between polls.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 5_000);
    return () => clearInterval(t);
  }, []);

  const routesById = useMemo(() => new Map(org.routes.map((r) => [r.id, r])), [org.routes]);
  const running = buses.filter((b) => !b.onBreak).length;

  return (
    <div className={`page ${embedded ? 'is-embedded' : ''}`} style={{ ['--org-color' as string]: orgColor }}>
      {!embedded && (
        <header className="topbar">
          <div className="org">
            {org.logoUrl ? <img src={org.logoUrl} alt="" className="org-logo" /> : <span className="org-dot" />}
            <div>
              <h1>{org.name}</h1>
              <p className="live-label"><span className="live-dot" />Live shuttle map</p>
            </div>
          </div>
          <a className="brand" href="https://shuttler.net" target="_blank" rel="noreferrer">Shuttler</a>
        </header>
      )}

      <main className="map-area">
        {GOOGLE_MAPS_API_KEY ? (
          <LiveMap org={org} buses={buses} orgColor={orgColor} clockOffsetMs={clockOffsetMs} embedded={embedded} />
        ) : (
          <div className="map-missing">Map unavailable: no Google Maps key is set.</div>
        )}
        {/* Kept mounted so screen readers announce "Reconnecting…" when it appears. */}
        <div role="status">{reconnecting && <div className="pill pill-warn">Reconnecting…</div>}</div>
      </main>

      {/* Only the shuttle count is a live region. The bus list's "updated 12s ago"
          text changes every 5 s, so announcing it would talk over screen reader
          users nonstop; they can read the list when they move to it. */}
      <section className="sheet">
        <p className="sheet-title" role="status">
          {buses.length === 0
            ? 'No shuttles running right now'
            : `${running} shuttle${running === 1 ? '' : 's'} running`}
        </p>
        {buses.length > 0 && (
          <ul className="bus-list">
            {buses.map((bus) => {
              const route = bus.routeId ? routesById.get(bus.routeId) : undefined;
              const ageSeconds = (Date.now() + clockOffsetMs - bus.updatedAtMs) / 1000;
              const seats = occupancyLabel(bus.occupancy);
              return (
                <li key={bus.id}>
                  <span className="route-dot" style={{ background: routeColor(route, orgColor) }} />
                  <span className="bus-name">{route?.name ?? 'Shuttle'}</span>
                  <span className="bus-meta">
                    {[bus.onBreak ? 'On break' : seats, `updated ${formatAgo(ageSeconds)}`].filter(Boolean).join(' · ')}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {!embedded && (APP_STORE_URL || PLAY_STORE_URL) && (
          <div className="app-banner">
            <p>Want the shuttle to stop for you? Request a stop in the Shuttler app.</p>
            <div className="store-links">
              {APP_STORE_URL && <a className="button" href={APP_STORE_URL} target="_blank" rel="noreferrer">App Store</a>}
              {PLAY_STORE_URL && <a className="button" href={PLAY_STORE_URL} target="_blank" rel="noreferrer">Google Play</a>}
            </div>
          </div>
        )}
        {embedded && (
          <a className="powered" href={`https://live.shuttler.net/${org.slug}`} target="_blank" rel="noreferrer">
            Powered by Shuttler
          </a>
        )}
      </section>
    </div>
  );
}

function Landing() {
  return (
    <Centered>
      <h1>Shuttler live maps</h1>
      <p>Open the link your school or venue shared, like live.shuttler.net/your-campus.</p>
      <a className="button" href="https://shuttler.net">Learn about Shuttler</a>
    </Centered>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="centered">{children}</div>;
}
