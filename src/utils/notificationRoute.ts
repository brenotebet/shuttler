// src/utils/notificationRoute.ts
// Decides which screen a tapped push notification opens. Pure (no React
// Navigation import) so the routing table is unit-tested; App.tsx's
// NotificationDeepLinker does the navigating.

/** Root stack screens a notification can open. */
export type NotificationTarget = 'DriverHome' | 'StudentHome' | 'StudentHistory';

export type NotificationRoute = {
  name: NotificationTarget;
  params?: { screen: 'Map'; params: { focusStopId?: string; focusStopName?: string } };
};

/** How long a tap waits for its screen to exist. On a cold start the app
 *  shows the sign-in stack behind the loading overlay until auth and the
 *  member doc resolve; past this, the tap is dropped rather than jumping
 *  the user to another screen much later. */
export const NOTIFICATION_ROUTE_WAIT_MS = 30_000;

/**
 * Returns the screen for a notification's `data`, or null when it has no
 * screen or that screen isn't in the stack the user has right now
 * (`routeNames`, the root navigator's routes). Null means "not yet" on a
 * cold start: the caller retries when the stack changes.
 */
export function notificationRoute(
  data: Record<string, unknown> | null | undefined,
  routeNames: readonly string[],
): NotificationRoute | null {
  const type = typeof data?.type === 'string' ? data.type : null;
  if (!type) return null;

  const available = (route: NotificationRoute) =>
    routeNames.includes(route.name) ? route : null;

  switch (type) {
    case 'new_request':
      return available({ name: 'DriverHome' });
    case 'bus_arriving':
    case 'bus_approaching': {
      const stopId = typeof data?.stopId === 'string' && data.stopId ? data.stopId : undefined;
      const stopName = typeof data?.stopName === 'string' ? data.stopName : undefined;
      return available(stopId
        ? { name: 'StudentHome', params: { screen: 'Map', params: { focusStopId: stopId, focusStopName: stopName } } }
        : { name: 'StudentHome' });
    }
    case 'service_alert':
      // Riders land on the live map, where the alert banner is showing.
      // Drivers/admins don't have StudentHome in their stack — send them home.
      return available({ name: 'StudentHome' }) ?? available({ name: 'DriverHome' });
    case 'request_cancelled':
      return available({ name: 'StudentHome' });
    case 'request_completed':
      return available({ name: 'StudentHistory' });
    default:
      return null;
  }
}
