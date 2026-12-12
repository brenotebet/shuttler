// __tests__/utils.shiftOrg.test.ts
import { shiftLeftItsOrg } from '../src/utils/shiftOrg';

describe('shiftLeftItsOrg', () => {
  it('is false while the shift org is still selected', () => {
    expect(shiftLeftItsOrg('mckendree', 'mckendree')).toBe(false);
  });

  it('is true once the org is cleared (Switch Organization)', () => {
    expect(shiftLeftItsOrg('mckendree', '')).toBe(true);
    expect(shiftLeftItsOrg('mckendree', null)).toBe(true);
    expect(shiftLeftItsOrg('mckendree', undefined)).toBe(true);
  });

  it('is true once a different org is selected', () => {
    expect(shiftLeftItsOrg('mckendree', 'other-org')).toBe(true);
  });

  it('is false when no shift org is recorded', () => {
    expect(shiftLeftItsOrg('', 'mckendree')).toBe(false);
    expect(shiftLeftItsOrg(null, '')).toBe(false);
    expect(shiftLeftItsOrg(undefined, undefined)).toBe(false);
  });
});
