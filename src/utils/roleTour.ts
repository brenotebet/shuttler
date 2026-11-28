// src/utils/roleTour.ts
//
// The first-login tour for riders, parents and drivers (see
// src/components/RoleTour.tsx). Unlike the admin setup guide there's nothing
// to set up, so it's a short sequence: each step highlights a real control and
// the user taps Next. Steps whose control isn't on screen are left out.

export type RoleTourRole = 'student' | 'parent' | 'driver';

export type RoleTourTarget =
  | 'requestBar'
  | 'linkChild'
  | 'childPill'
  | 'routeFilter'
  | 'mapButtons'
  | 'shareToggle'
  | 'currentStop'
  | 'routeProgress'
  | 'menuTab';

export type RoleTourStep = { target: RoleTourTarget; title: string; body: string };

export type RoleTourStatus = 'active' | 'done' | 'skipped';

const MENU_STEP_RIDER: RoleTourStep = {
  target: 'menuTab',
  title: 'Everything else is in Menu',
  body: 'Your ride history, notification settings and this tour are here.',
};

const STEPS: Record<RoleTourRole, RoleTourStep[]> = {
  student: [
    {
      target: 'requestBar',
      title: 'Request a stop',
      body: 'When a bus is online, tap here and pick your stop. The driver sees your request right away. You can also tap a stop pin on the map.',
    },
    {
      target: 'routeFilter',
      title: 'Pick the routes you ride',
      body: 'Each route has its own color. Tap here to show only your routes, or switch back to All routes.',
    },
    {
      target: 'mapButtons',
      title: 'Find your way around',
      body: 'Center the map on you, or zoom out to see every stop.',
    },
    MENU_STEP_RIDER,
  ],
  parent: [
    {
      target: 'linkChild',
      title: 'Link your child',
      body: 'Start here: add your child\'s account. Then you\'ll see their bus and get notified when it reaches their stop.',
    },
    {
      target: 'childPill',
      title: 'Who you\'re tracking',
      body: 'This shows which child\'s rides you\'re following. If you\'ve linked more than one, tap to switch.',
    },
    {
      target: 'routeFilter',
      title: 'Show your child\'s route',
      body: 'Each route has its own color. Tap here to show only the routes your child rides.',
    },
    {
      target: 'mapButtons',
      title: 'Find your way around',
      body: 'Center the map on you, or zoom out to see every stop.',
    },
    {
      target: 'menuTab',
      title: 'Everything else is in Menu',
      body: 'Past pickups, notification settings, linked children and this tour are here.',
    },
  ],
  driver: [
    {
      target: 'shareToggle',
      title: 'Go online',
      body: 'Tap Start Sharing when your shift starts, so riders see your bus and can request stops. Tap Stop Sharing when you\'re done.',
    },
    {
      target: 'currentStop',
      title: 'Your current stop',
      body: 'The stop you\'re closest to and how many riders are waiting there.',
    },
    {
      target: 'routeProgress',
      title: 'Your route and requests',
      body: 'Pick the route you\'re driving here. Each stop shows its requests. Tap a stop to see who\'s waiting.',
    },
    {
      target: 'menuTab',
      title: 'Everything else is in Menu',
      body: 'Your shift history, notification settings and this tour are here.',
    },
  ],
};

/** The role's steps whose control is on screen, in order. */
export function buildRoleTourSteps(
  role: RoleTourRole,
  available: readonly RoleTourTarget[],
): RoleTourStep[] {
  return STEPS[role].filter((s) => available.includes(s.target));
}

/**
 * The first step not yet seen. Tracked by target rather than index, so a
 * step appearing or going away mid-tour (a parent links a child) doesn't
 * shift the user to the wrong step.
 */
export function currentRoleTourStep(
  steps: readonly RoleTourStep[],
  seen: ReadonlySet<RoleTourTarget>,
): RoleTourStep | null {
  return steps.find((s) => !seen.has(s.target)) ?? null;
}

export function roleTourStorageKey(orgId: string, uid: string): string {
  return `role_tour_${orgId}_${uid}`;
}

/**
 * Run on its own only for new users. Anyone who already saw the old welcome
 * slides (`legacyOnboardingSeen`) isn't interrupted after updating; they can
 * start it from the Menu.
 */
export function shouldAutoRunRoleTour(
  saved: RoleTourStatus | null,
  legacyOnboardingSeen: boolean,
): boolean {
  if (saved === 'active') return true;
  if (saved === 'done' || saved === 'skipped') return false;
  return !legacyOnboardingSeen;
}

export function toRoleTourRole(role: string | null | undefined): RoleTourRole | null {
  return role === 'student' || role === 'parent' || role === 'driver' ? role : null;
}
