export function formatAgo(seconds: number): string {
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${Math.round(seconds)}s ago`;
  const mins = Math.round(seconds / 60);
  return `${mins} min ago`;
}

export function occupancyLabel(occupancy: 'open' | 'filling' | 'full' | null): string | null {
  if (occupancy === 'open') return 'Seats available';
  if (occupancy === 'filling') return 'Filling up';
  if (occupancy === 'full') return 'Full';
  return null;
}

/** Slug from the page path: live.shuttler.net/<slug>. */
export function slugFromPath(pathname: string): string | null {
  const first = pathname.split('/').filter(Boolean)[0];
  if (!first) return null;
  const slug = decodeURIComponent(first).toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug) ? slug : null;
}
