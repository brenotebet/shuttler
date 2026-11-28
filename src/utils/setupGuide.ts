// src/utils/setupGuide.ts
//
// The interactive setup guide on the Org Setup screen. It points at the next
// thing a new admin should tap, and moves on when they actually do it (a stop
// is saved, a route is created, an invite is shared) rather than on a "Next"
// button. This file is the pure part: which step to show for the screen's
// current state. See src/components/SetupGuide.tsx for the UI.

export type SetupGuideStepId =
  | 'openStopsTab'
  | 'openStopsView'
  | 'addFirstStop'
  | 'placeStop'
  | 'addMoreStops'
  | 'newRoute'
  | 'nameRoute'
  | 'pickRouteStops'
  | 'saveRoute'
  | 'routeAllStops'
  | 'openUsersTab'
  | 'tapInvite'
  | 'shareInvite'
  | 'done';

/** Everything the guide needs to know about the screen, reported by its tabs. */
export type SetupGuideState = {
  tab: string;
  stopsView: 'stops' | 'routes';
  stopMode: 'list' | 'add' | 'edit';
  stopCount: number;
  routeCount: number;
  /** Stops on no route, which riders can't request (only counted once a route exists). */
  unroutedStopCount: number;
  /** The route editor, while it's open. */
  routeEditor: { hasName: boolean; stopCount: number } | null;
  inviteSheetOpen: boolean;
  /** A driver invite was shared from the invite sheet during the guide. */
  driverInviteShared: boolean;
  hasDriver: boolean;
};

/**
 * - spotlight: dim the screen except the target button (fixed-position
 *   controls: tabs, Add stop, New route, Invite).
 * - inline: a tip card that sits in the content (forms and scrolling sheets,
 *   where a cutout would drift as the content moves).
 */
export type SetupGuideStep = {
  id: SetupGuideStepId;
  kind: 'spotlight' | 'inline';
  /** Which of the guide's three parts this step belongs to (1-based). */
  part: 1 | 2 | 3;
  title: string;
  body: string;
};

export const SETUP_GUIDE_PARTS = 3;

/**
 * The rider map stays on "Almost there!" until the org has this many stops
 * (see orgReady in screens/MapScreen.tsx), so the guide asks for at least
 * this many before moving on to routes.
 */
export const MIN_STOPS_FOR_RIDERS = 2;

const STEPS: Record<Exclude<SetupGuideStepId, 'done'>, SetupGuideStep> = {
  openStopsTab: {
    id: 'openStopsTab', kind: 'spotlight', part: 1,
    title: 'Start with your stops',
    body: 'Open Stops to add the places riders get picked up.',
  },
  openStopsView: {
    id: 'openStopsView', kind: 'spotlight', part: 1,
    title: 'Add stops first',
    body: 'A route connects stops, so add at least two before you make one.',
  },
  addFirstStop: {
    id: 'addFirstStop', kind: 'spotlight', part: 1,
    title: 'Add your first stop',
    body: 'Tap Add stop to drop a pin where riders wait. You can also tap the map later.',
  },
  placeStop: {
    id: 'placeStop', kind: 'inline', part: 1,
    title: 'Name it and place the pin',
    body: 'Search for a place or tap the map, drag the pin to the exact curb, then save it.',
  },
  addMoreStops: {
    id: 'addMoreStops', kind: 'inline', part: 1,
    title: 'Add the rest of your stops',
    body: 'Add every place the bus picks up (riders need at least two). When they\'re all on the map, connect them into a route.',
  },
  newRoute: {
    id: 'newRoute', kind: 'spotlight', part: 2,
    title: 'Create your first route',
    body: 'A route is the loop a bus drives. Tap New route.',
  },
  nameRoute: {
    id: 'nameRoute', kind: 'inline', part: 2,
    title: 'Name the route',
    body: 'Riders see this name, so keep it short, like "Campus Loop".',
  },
  pickRouteStops: {
    id: 'pickRouteStops', kind: 'inline', part: 2,
    title: 'Add stops in the order the bus visits them',
    body: 'Tap stops below or on the map. The bus loops back to the first one at the end.',
  },
  saveRoute: {
    id: 'saveRoute', kind: 'inline', part: 2,
    title: 'Looks good. Tap Save',
    body: 'You can set the route\'s hours below first, or change them any time later.',
  },
  routeAllStops: {
    id: 'routeAllStops', kind: 'inline', part: 2,
    title: 'Add your new stops to a route',
    body: 'Riders can only request stops that are on a route. Open your route and tap the new stops to add them.',
  },
  openUsersTab: {
    id: 'openUsersTab', kind: 'spotlight', part: 3,
    title: 'Now invite a driver',
    body: 'Buses show up for riders once a driver goes online. Open Users.',
  },
  tapInvite: {
    id: 'tapInvite', kind: 'spotlight', part: 3,
    title: 'Invite your first driver',
    body: 'Tap Invite to send them a sign-up message.',
  },
  shareInvite: {
    id: 'shareInvite', kind: 'inline', part: 3,
    title: 'Pick Driver, then Share invite',
    body: 'Once they sign up, change their role to Driver here and they can go online.',
  },
};

export function getSetupGuideStep(id: Exclude<SetupGuideStepId, 'done'>): SetupGuideStep {
  return STEPS[id];
}

/**
 * The step to show right now, 'done' once setup is finished, or null when
 * the guide has nothing to say about what's on screen (it stays out of the
 * way, e.g. while editing an existing route after the routes part is done).
 */
export function currentSetupGuideStep(s: SetupGuideState): SetupGuideStepId | null {
  const routesDone = s.stopCount >= MIN_STOPS_FOR_RIDERS && s.routeCount > 0 && s.unroutedStopCount === 0;

  if (!routesDone) {
    if (s.routeEditor) {
      if (!s.routeEditor.hasName) return 'nameRoute';
      // An org with too few stops can only add the ones it has.
      if (s.routeEditor.stopCount < Math.min(MIN_STOPS_FOR_RIDERS, s.stopCount)) return 'pickRouteStops';
      return 'saveRoute';
    }
    if (s.tab !== 'stops') return 'openStopsTab';
    if (s.stopsView === 'stops' && s.stopMode !== 'list') return 'placeStop';
    if (s.stopCount === 0) return s.stopsView === 'routes' ? 'openStopsView' : 'addFirstStop';
    if (s.stopCount < MIN_STOPS_FOR_RIDERS) return s.stopsView === 'routes' ? 'openStopsView' : 'addMoreStops';
    if (s.routeCount > 0) return 'routeAllStops'; // a route exists but some stops aren't on it
    return s.stopsView === 'routes' ? 'newRoute' : 'addMoreStops';
  }

  if (s.hasDriver || s.driverInviteShared) return 'done';
  if (s.routeEditor) return null;
  if (s.inviteSheetOpen) return 'shareInvite';
  if (s.tab !== 'users') return 'openUsersTab';
  return 'tapInvite';
}

/** Saved per admin per org. Absent means the guide never started. */
export type SetupGuideStatus = 'active' | 'done' | 'skipped';

export function setupGuideStorageKey(orgId: string, uid: string): string {
  return `setup_guide_${orgId}_${uid}`;
}

/**
 * Whether the guide should run when the Org Setup screen opens.
 * It starts on its own only for a brand-new org (no stops yet), so an admin
 * invited into a configured org isn't walked through steps that are done.
 * A replay from the menu always starts it.
 */
export function shouldRunSetupGuide(
  saved: SetupGuideStatus | null,
  opts: { orgHasStops: boolean; replay: boolean },
): boolean {
  if (opts.replay) return true;
  if (saved === 'active') return true;
  if (saved === 'done' || saved === 'skipped') return false;
  return !opts.orgHasStops;
}
