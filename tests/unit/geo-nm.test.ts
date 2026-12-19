import { describe, expect, it } from 'vitest';
import { formatNauticalMiles, KM_PER_NM } from '../../src/tools/geo';

describe('nautical miles', () => {
  it('uses the international nautical mile', () => {
    expect(KM_PER_NM).toBe(1.852);
  });
  it('formats km as nautical miles with French notation', () => {
    expect(formatNauticalMiles(23.2)).toBe('12,5 NM');
    expect(formatNauticalMiles(47.5)).toBe('25,6 NM');
    expect(formatNauticalMiles(1.852)).toBe('1,00 NM');
  });
});
