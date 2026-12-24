import { describe, expect, it } from 'vitest';
import { formatLatLon } from '../../src/tools/geo';

describe('a position without a name', () => {
  it('reads in degrees and minutes, as on a chart', () => {
    expect(formatLatLon(48.38, -4.49)).toBe('48°22,80′\u00a0N, 4°29,40′\u00a0O');
    expect(formatLatLon(-33.0875, 151.2)).toBe('33°05,25′\u00a0S, 151°12,00′\u00a0E');
  });
  it('never writes sixty minutes', () => {
    expect(formatLatLon(47.99999, -0.00001)).toBe('48°00,00′\u00a0N, 0°00,00′\u00a0O');
  });
});
