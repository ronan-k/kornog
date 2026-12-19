import { describe, expect, it } from 'vitest';
import { dayKey } from '../../src/data/day';

const at = (iso: string) => Date.parse(iso) / 1000;

describe('dayKey', () => {
  it('uses the fixed offset when given a number', () => {
    expect(dayKey(at('2027-01-10T23:30:00Z'), 3600)).toBe('2027-01-11');
    expect(dayKey(at('2027-01-10T03:00:00Z'), -18000)).toBe('2027-01-09');
    expect(dayKey(at('2027-01-10T12:30:00Z'), 43200)).toBe('2027-01-11');
  });

  it('follows the daylight-saving change of an IANA zone', () => {
    // Paris switches to UTC+2 on 2027-03-28 at 01:00 UTC
    expect(dayKey(at('2027-03-27T22:30:00Z'), 'Europe/Paris')).toBe('2027-03-27'); // 23:30 CET
    expect(dayKey(at('2027-03-28T22:30:00Z'), 'Europe/Paris')).toBe('2027-03-29'); // 00:30 CEST
    // A fixed +1 h offset gets the second one wrong: that is the bug the zone fixes
    expect(dayKey(at('2027-03-28T22:30:00Z'), 3600)).toBe('2027-03-28');
  });

  it('falls back to the offset for an unknown zone', () => {
    expect(dayKey(at('2027-01-10T23:30:00Z'), 'Nowhere/Atlantis', 3600)).toBe('2027-01-11');
  });
});
