import { reconcileSelectedChild } from '../src/utils/childSelection';

const ana = { id: 'a', name: 'Ana' };
const ben = { id: 'b', name: 'Ben' };
const cal = { id: 'c', name: 'Cal' };

describe('reconcileSelectedChild', () => {
  it('keeps the selected child while they are still in the list', () => {
    expect(reconcileSelectedChild(ana, [ana, ben, cal])).toBe(ana);
  });

  it('uses the freshly loaded profile for the selected child', () => {
    const anaUpdated = { id: 'a', name: 'Ana', grade: '4' };
    expect(reconcileSelectedChild(ana, [anaUpdated, ben])).toBe(anaUpdated);
  });

  it('drops a removed child instead of requesting pickups for them', () => {
    expect(reconcileSelectedChild(ana, [ben, cal])).toBeNull();
  });

  it('drops a child removed and re-added under a corrected name', () => {
    // There is no edit — fixing a typo is remove + add, which makes a new id.
    const anna = { id: 'a2', name: 'Anna' };
    expect(reconcileSelectedChild(ana, [ben, anna])).toBeNull();
  });

  it('falls back to the only child', () => {
    expect(reconcileSelectedChild(ana, [ben])).toBe(ben);
    expect(reconcileSelectedChild(null, [ben])).toBe(ben);
  });

  it('selects nothing when there are no children, or several and none chosen', () => {
    expect(reconcileSelectedChild(ana, [])).toBeNull();
    expect(reconcileSelectedChild(null, [ana, ben])).toBeNull();
  });
});
