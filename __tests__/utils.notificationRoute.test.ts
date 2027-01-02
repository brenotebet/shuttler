// __tests__/utils.notificationRoute.test.ts
// Tests for the screen a tapped push notification opens.

import { notificationRoute } from '../src/utils/notificationRoute';

// Root routes of each stack in navigation/StackNavigator.tsx (trimmed).
const SIGN_IN_STACK = ['OrgSelector', 'CreateOrg', 'Auth'];
const RIDER_STACK = ['StudentHome', 'StudentHistory', 'ParentChildLink', 'Profile'];
const DRIVER_STACK = ['DriverHome', 'DriverHistory', 'AdminDriver', 'Profile'];
const NEW_ADMIN_STACK = ['AdminOrgSetup', 'DriverHome', 'DriverHistory', 'Profile'];

describe('notificationRoute', () => {
  it('waits while only the sign-in stack is mounted (cold start)', () => {
    for (const type of ['new_request', 'bus_arriving', 'bus_approaching', 'service_alert', 'request_cancelled', 'request_completed']) {
      expect(notificationRoute({ type, orgId: 'o1' }, SIGN_IN_STACK)).toBeNull();
    }
  });

  it('opens the driver home for a new stop request', () => {
    expect(notificationRoute({ type: 'new_request' }, DRIVER_STACK)).toEqual({ name: 'DriverHome' });
    expect(notificationRoute({ type: 'new_request' }, NEW_ADMIN_STACK)).toEqual({ name: 'DriverHome' });
  });

  it('focuses the stop on the rider map for arriving and approaching alerts', () => {
    for (const type of ['bus_arriving', 'bus_approaching']) {
      expect(notificationRoute({ type, stopId: 's1', stopName: 'Library' }, RIDER_STACK)).toEqual({
        name: 'StudentHome',
        params: { screen: 'Map', params: { focusStopId: 's1', focusStopName: 'Library' } },
      });
    }
  });

  it('opens the rider map without a focus when the alert has no stop', () => {
    expect(notificationRoute({ type: 'bus_arriving' }, RIDER_STACK)).toEqual({ name: 'StudentHome' });
    expect(notificationRoute({ type: 'bus_arriving', stopId: '' }, RIDER_STACK)).toEqual({ name: 'StudentHome' });
  });

  it('sends service alerts to the rider map, or to the driver home for staff', () => {
    expect(notificationRoute({ type: 'service_alert' }, RIDER_STACK)).toEqual({ name: 'StudentHome' });
    expect(notificationRoute({ type: 'service_alert' }, DRIVER_STACK)).toEqual({ name: 'DriverHome' });
  });

  it('opens the rider map for a cancelled request and history for a completed one', () => {
    expect(notificationRoute({ type: 'request_cancelled' }, RIDER_STACK)).toEqual({ name: 'StudentHome' });
    expect(notificationRoute({ type: 'request_completed' }, RIDER_STACK)).toEqual({ name: 'StudentHistory' });
  });

  it('returns null for a screen the current stack does not have', () => {
    expect(notificationRoute({ type: 'new_request' }, RIDER_STACK)).toBeNull();
    expect(notificationRoute({ type: 'request_completed' }, DRIVER_STACK)).toBeNull();
  });

  it('ignores notifications without a known type', () => {
    expect(notificationRoute(undefined, RIDER_STACK)).toBeNull();
    expect(notificationRoute({}, RIDER_STACK)).toBeNull();
    expect(notificationRoute({ type: 42 }, RIDER_STACK)).toBeNull();
    expect(notificationRoute({ type: 'member_approved' }, RIDER_STACK)).toBeNull();
  });
});
