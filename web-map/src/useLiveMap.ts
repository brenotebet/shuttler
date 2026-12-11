// Polls GET /public/live/:slug. Pauses while the tab is hidden (no point
// spending requests on a page nobody is looking at) and backs off on errors.

import { useEffect, useRef, useState } from 'react';
import { API_URL, POLL_INTERVAL_MS } from './config';
import { reuseIfUnchanged } from './reuseIfUnchanged';
import type { PublicLiveResponse, PublicOrgConfig } from './types';

export type LiveMapState =
  | { status: 'loading' }
  | { status: 'not_found' }
  | { status: 'ready'; data: PublicLiveResponse; receivedAtMs: number; reconnecting: boolean }
  | { status: 'error' };

const MAX_BACKOFF_MS = 30_000;

export function useLiveMap(slug: string): LiveMapState {
  const [state, setState] = useState<LiveMapState>({ status: 'loading' });
  const failures = useRef(0);
  const lastOrg = useRef<PublicOrgConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | null = null;
    failures.current = 0;
    lastOrg.current = null;
    setState({ status: 'loading' });

    const schedule = (ms: number) => {
      clearTimeout(timer);
      if (!cancelled && !document.hidden) timer = setTimeout(load, ms);
    };

    async function load() {
      controller?.abort();
      controller = new AbortController();
      try {
        const res = await fetch(`${API_URL}/public/live/${encodeURIComponent(slug)}`, { signal: controller.signal });
        if (cancelled) return;
        if (res.status === 404) {
          setState({ status: 'not_found' });
          return; // The map is off or the link is wrong: stop polling.
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as PublicLiveResponse;
        if (cancelled) return;
        failures.current = 0;
        // Same org config as last poll → same object, so the map keeps its
        // route lines and stop pins instead of redrawing them (see reuseIfUnchanged).
        const org = reuseIfUnchanged(lastOrg.current, data.org);
        lastOrg.current = org;
        setState({ status: 'ready', data: { ...data, org }, receivedAtMs: Date.now(), reconnecting: false });
        schedule(POLL_INTERVAL_MS);
      } catch (err) {
        if (cancelled || (err as Error)?.name === 'AbortError') return;
        failures.current += 1;
        setState((prev) => (prev.status === 'ready' ? { ...prev, reconnecting: true } : { status: 'error' }));
        schedule(Math.min(MAX_BACKOFF_MS, POLL_INTERVAL_MS * 2 ** failures.current));
      }
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
      } else {
        load();
      }
    };

    load();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [slug]);

  return state;
}
