import {
  currentSetupGuideStep,
  shouldRunSetupGuide,
  type SetupGuideState,
} from '../src/utils/setupGuide';

const base: SetupGuideState = {
  tab: 'stops',
  stopsView: 'stops',
  stopMode: 'list',
  stopCount: 0,
  routeCount: 0,
  unroutedStopCount: 0,
  routeEditor: null,
  inviteSheetOpen: false,
  driverInviteShared: false,
  hasDriver: false,
};
const step = (over: Partial<SetupGuideState>) => currentSetupGuideStep({ ...base, ...over });

describe('currentSetupGuideStep: stops and routes', () => {
  it('sends the admin to the Stops tab from anywhere else', () => {
    expect(step({ tab: 'profile' })).toBe('openStopsTab');
  });

  it('points at Add stop on an empty org', () => {
    expect(step({})).toBe('addFirstStop');
  });

  it('sends the admin back to stops if they open Routes with no stops', () => {
    expect(step({ stopsView: 'routes' })).toBe('openStopsView');
  });

  it('explains the stop form while adding or editing a stop', () => {
    expect(step({ stopMode: 'add' })).toBe('placeStop');
    expect(step({ stopMode: 'edit', stopCount: 2 })).toBe('placeStop');
  });

  it('asks for more stops after the first, then points at New route', () => {
    expect(step({ stopCount: 1 })).toBe('addMoreStops');
    expect(step({ stopCount: 4, stopsView: 'routes' })).toBe('newRoute');
  });

  it('needs two stops before routes, since the rider map needs two', () => {
    expect(step({ stopCount: 1, stopsView: 'routes' })).toBe('openStopsView');
    // A route made with one stop doesn't finish this part.
    expect(step({ stopCount: 1, routeCount: 1, tab: 'stops' })).toBe('addMoreStops');
    expect(step({ stopCount: 1, routeCount: 1, tab: 'users' })).toBe('openStopsTab');
  });

  it('sends the admin to add new stops to the route before inviting', () => {
    const routed = { stopCount: 2, routeCount: 1, unroutedStopCount: 1 };
    expect(step({ ...routed })).toBe('routeAllStops');
    expect(step({ ...routed, stopsView: 'routes' })).toBe('routeAllStops');
    expect(step({ ...routed, routeEditor: { hasName: true, stopCount: 1 } })).toBe('pickRouteStops');
    expect(step({ ...routed, unroutedStopCount: 0, tab: 'users' })).toBe('tapInvite');
  });

  it('walks through the route editor: name, stops, save', () => {
    const open = { stopCount: 4, stopsView: 'routes' as const };
    expect(step({ ...open, routeEditor: { hasName: false, stopCount: 0 } })).toBe('nameRoute');
    expect(step({ ...open, routeEditor: { hasName: true, stopCount: 1 } })).toBe('pickRouteStops');
    expect(step({ ...open, routeEditor: { hasName: true, stopCount: 2 } })).toBe('saveRoute');
  });

  it('lets a one-stop org save a one-stop route', () => {
    expect(step({ stopCount: 1, routeEditor: { hasName: true, stopCount: 1 } })).toBe('saveRoute');
  });
});

describe('currentSetupGuideStep: driver invite', () => {
  const routed = { stopCount: 3, routeCount: 1 };

  it('moves to the Users tab once a route exists', () => {
    expect(step({ ...routed, tab: 'stops' })).toBe('openUsersTab');
  });

  it('points at Invite, then explains the invite sheet', () => {
    expect(step({ ...routed, tab: 'users' })).toBe('tapInvite');
    expect(step({ ...routed, tab: 'users', inviteSheetOpen: true })).toBe('shareInvite');
  });

  it('finishes when a driver invite is shared or a driver already exists', () => {
    expect(step({ ...routed, tab: 'users', driverInviteShared: true })).toBe('done');
    expect(step({ ...routed, hasDriver: true })).toBe('done');
  });

  it('stays quiet while an existing route is being edited', () => {
    expect(step({ ...routed, routeEditor: { hasName: true, stopCount: 3 } })).toBeNull();
  });
});

describe('shouldRunSetupGuide', () => {
  it('starts on its own only for an org with no stops', () => {
    expect(shouldRunSetupGuide(null, { orgHasStops: false, replay: false })).toBe(true);
    expect(shouldRunSetupGuide(null, { orgHasStops: true, replay: false })).toBe(false);
  });

  it('resumes an unfinished guide and respects skip/done', () => {
    expect(shouldRunSetupGuide('active', { orgHasStops: true, replay: false })).toBe(true);
    expect(shouldRunSetupGuide('skipped', { orgHasStops: false, replay: false })).toBe(false);
    expect(shouldRunSetupGuide('done', { orgHasStops: false, replay: false })).toBe(false);
  });

  it('always runs on a replay', () => {
    expect(shouldRunSetupGuide('done', { orgHasStops: true, replay: true })).toBe(true);
  });
});
