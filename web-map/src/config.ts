// Build-time settings (see .env.example).

export const API_URL: string = import.meta.env.VITE_API_URL ?? 'https://shuttler-production.up.railway.app';
export const GOOGLE_MAPS_API_KEY: string = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';
export const GOOGLE_MAPS_MAP_ID: string = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
export const APP_STORE_URL: string = import.meta.env.VITE_APP_STORE_URL ?? 'https://apps.apple.com/app/id6766946816';
export const PLAY_STORE_URL: string = import.meta.env.VITE_PLAY_STORE_URL ?? '';

/** How often the page asks the backend for bus positions. Drivers write about every 4 s. */
export const POLL_INTERVAL_MS = 5_000;

/** Colors used when an org hasn't set its own (matches the app's PRIMARY_COLOR). */
export const DEFAULT_ORG_COLOR = '#16a34a';
