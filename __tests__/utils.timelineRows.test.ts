// __tests__/utils.timelineRows.test.ts
import { buildTimelineRows, compactBusLine } from '../src/utils/timelineRows';

const loop = ['Stadium', 'Chapel', 'Science Building', 'Parking Lot B', 'North Hall'];
const names = (rows: ReturnType<typeof buildTimelineRows>) =>
  rows.map((r) => (r.kind === 'gap' ? `+${r.count}` : r.name));

describe('buildTimelineRows', () => {
  it('lists the next three stops', () => {
    expect(names(buildTimelineRows(loop, null))).toEqual(['Stadium', 'Chapel', 'Science Building']);
  });

  it('adds the rider stop right after the three when it is fourth', () => {
    expect(names(buildTimelineRows(loop, 'Parking Lot B'))).toEqual([
      'Stadium', 'Chapel', 'Science Building', 'Parking Lot B',
    ]);
  });

  it('folds the stops in between when the rider stop is further', () => {
    expect(names(buildTimelineRows(loop, 'North Hall'))).toEqual([
      'Stadium', 'Chapel', 'Science Building', '+1', 'North Hall',
    ]);
  });

  it('adds nothing when the rider stop is already listed, off the route, or where the bus is', () => {
    expect(names(buildTimelineRows(loop, 'Chapel'))).toHaveLength(3);
    expect(names(buildTimelineRows(loop, 'Library'))).toHaveLength(3);
    expect(names(buildTimelineRows(loop, 'North Hall', 'North Hall'))).toHaveLength(3);
  });

  it('keeps the original position as the index (NEXT is index 0)', () => {
    const rows = buildTimelineRows(loop, 'North Hall');
    const last = rows[rows.length - 1];
    expect(last).toEqual({ kind: 'stop', name: 'North Hall', index: 4 });
  });
});

describe('compactBusLine', () => {
  it('names the stop the bus is at and the one after', () => {
    expect(compactBusLine('Chapel', ['Science Building', 'Parking Lot B'])).toBe('At Chapel · next Science Building');
  });

  it('names the next stop when the bus is between stops', () => {
    expect(compactBusLine(null, ['North Hall', 'Stadium'])).toBe('Heading to North Hall');
  });

  it('handles a one-stop route and an unknown position', () => {
    expect(compactBusLine('Chapel', [])).toBe('At Chapel');
    expect(compactBusLine(null, [])).toBeNull();
  });
});
