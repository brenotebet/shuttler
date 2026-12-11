import { reuseIfUnchanged } from '../web-map/src/reuseIfUnchanged';

const org = () => ({
  slug: 'mckendree',
  name: 'McKendree University',
  stops: [{ id: 's1', name: 'Library', latitude: 38.6, longitude: -89.8 }],
  routes: [{ id: 'r1', name: 'Loop', stopIds: ['s1'], color: null as string | null, path: 'abc' }],
});

describe('reuseIfUnchanged', () => {
  it('returns the new value on the first poll', () => {
    const next = org();
    expect(reuseIfUnchanged(null, next)).toBe(next);
  });

  it('keeps the previous object when a poll returns the same contents', () => {
    const previous = org();
    expect(reuseIfUnchanged(previous, org())).toBe(previous);
  });

  it('takes the new object when anything changed', () => {
    const previous = org();
    const renamed = { ...org(), stops: [{ ...org().stops[0], name: 'Library (north door)' }] };
    expect(reuseIfUnchanged(previous, renamed)).toBe(renamed);

    const recolored = { ...org(), routes: [{ ...org().routes[0], color: '#ff0000' }] };
    expect(reuseIfUnchanged(previous, recolored)).toBe(recolored);
  });
});
