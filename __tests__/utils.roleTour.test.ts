import {
  buildRoleTourSteps,
  currentRoleTourStep,
  roleTourStorageKey,
  shouldAutoRunRoleTour,
  toRoleTourRole,
  type RoleTourTarget,
} from '../src/utils/roleTour';

const targets = (steps: { target: RoleTourTarget }[]) => steps.map((s) => s.target);

describe('buildRoleTourSteps', () => {
  it('orders rider steps and drops controls that are not on screen', () => {
    const steps = buildRoleTourSteps('student', ['menuTab', 'mapButtons', 'requestBar']);
    expect(targets(steps)).toEqual(['requestBar', 'mapButtons', 'menuTab']);
  });

  it('includes the route filter only when the org has routes to pick', () => {
    const all: RoleTourTarget[] = ['requestBar', 'routeFilter', 'mapButtons', 'menuTab'];
    expect(targets(buildRoleTourSteps('student', all))).toContain('routeFilter');
  });

  it('never shows a parent the request bar', () => {
    const steps = buildRoleTourSteps('parent', ['requestBar', 'linkChild', 'mapButtons', 'menuTab']);
    expect(targets(steps)).toEqual(['linkChild', 'mapButtons', 'menuTab']);
  });

  it('shows a parent with a linked child the tracking pill instead of the link card', () => {
    const steps = buildRoleTourSteps('parent', ['childPill', 'mapButtons', 'menuTab']);
    expect(targets(steps)[0]).toBe('childPill');
  });

  it('walks a driver from going online to the menu', () => {
    const steps = buildRoleTourSteps('driver', ['menuTab', 'routeProgress', 'currentStop', 'shareToggle']);
    expect(targets(steps)).toEqual(['shareToggle', 'currentStop', 'routeProgress', 'menuTab']);
  });
});

describe('currentRoleTourStep', () => {
  const steps = buildRoleTourSteps('student', ['requestBar', 'mapButtons', 'menuTab']);

  it('starts at the first step', () => {
    expect(currentRoleTourStep(steps, new Set())?.target).toBe('requestBar');
  });

  it('moves to the next unseen step', () => {
    expect(currentRoleTourStep(steps, new Set<RoleTourTarget>(['requestBar']))?.target).toBe('mapButtons');
  });

  it('is null once every step is seen', () => {
    expect(currentRoleTourStep(steps, new Set<RoleTourTarget>(['requestBar', 'mapButtons', 'menuTab']))).toBeNull();
  });

  it('stays on the right step when an earlier one goes away', () => {
    const parentBefore = buildRoleTourSteps('parent', ['linkChild', 'mapButtons', 'menuTab']);
    const seen = new Set<RoleTourTarget>(['linkChild']);
    expect(currentRoleTourStep(parentBefore, seen)?.target).toBe('mapButtons');
    // The parent linked a child: the link card is replaced by the pill.
    const parentAfter = buildRoleTourSteps('parent', ['childPill', 'mapButtons', 'menuTab']);
    expect(currentRoleTourStep(parentAfter, seen)?.target).toBe('childPill');
  });
});

describe('shouldAutoRunRoleTour', () => {
  it('runs for a brand-new user', () => {
    expect(shouldAutoRunRoleTour(null, false)).toBe(true);
  });

  it('does not interrupt someone who already saw the welcome slides', () => {
    expect(shouldAutoRunRoleTour(null, true)).toBe(false);
  });

  it('resumes a tour left mid-way', () => {
    expect(shouldAutoRunRoleTour('active', true)).toBe(true);
  });

  it('stays off once finished or skipped', () => {
    expect(shouldAutoRunRoleTour('done', false)).toBe(false);
    expect(shouldAutoRunRoleTour('skipped', false)).toBe(false);
  });
});

describe('helpers', () => {
  it('keys progress by org and user', () => {
    expect(roleTourStorageKey('org1', 'u1')).toBe('role_tour_org1_u1');
  });

  it('only gives riders, parents and drivers a tour', () => {
    expect(toRoleTourRole('student')).toBe('student');
    expect(toRoleTourRole('parent')).toBe('parent');
    expect(toRoleTourRole('driver')).toBe('driver');
    expect(toRoleTourRole('admin')).toBeNull();
    expect(toRoleTourRole(null)).toBeNull();
  });
});
