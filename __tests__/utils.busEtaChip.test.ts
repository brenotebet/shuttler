// __tests__/utils.busEtaChip.test.ts
import { busEtaChipText } from '../src/utils/busEtaChip';

const upcoming = ['North Hall', 'Stadium', 'Chapel', 'Science Building', 'Parking Lot B'];

describe('busEtaChipText', () => {
  it('without a request, shows driving time to the rider', () => {
    expect(busEtaChipText({ etaText: '3 mins', riderStop: null, atStop: null, upcoming })).toBe('3 mins to you');
    expect(busEtaChipText({ etaText: null, riderStop: null, atStop: null, upcoming })).toBeNull();
  });

  it('shows minutes only when the rider stop is the next stop', () => {
    expect(busEtaChipText({ etaText: '2 mins', riderStop: 'North Hall', atStop: null, upcoming })).toBe('2 mins to your stop');
    expect(busEtaChipText({ etaText: null, riderStop: 'North Hall', atStop: null, upcoming })).toBe('Your stop is next');
  });

  it('counts stops when the rider stop is further along the loop, ignoring the driving time', () => {
    expect(busEtaChipText({ etaText: '1 min', riderStop: 'Parking Lot B', atStop: null, upcoming })).toBe('5 stops to your stop');
    expect(busEtaChipText({ etaText: '1 min', riderStop: 'Stadium', atStop: null, upcoming })).toBe('2 stops to your stop');
  });

  it('says when the bus is at the rider stop', () => {
    expect(busEtaChipText({ etaText: '1 min', riderStop: 'Chapel', atStop: 'Chapel', upcoming })).toBe('At your stop');
  });

  it('shows nothing for a bus that does not serve the rider stop', () => {
    expect(busEtaChipText({ etaText: '1 min', riderStop: 'Library', atStop: null, upcoming })).toBeNull();
  });

  it('falls back to driving time when the route order is unknown', () => {
    expect(busEtaChipText({ etaText: '4 mins', riderStop: 'Library', atStop: null, upcoming: null })).toBe('4 mins to your stop');
  });
});
