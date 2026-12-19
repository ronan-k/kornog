import { describe, expect, it } from 'vitest';
import { DEFAULT_UNITS } from '../../src/data/units';
import { formatCurrent } from '../../src/panels/marine';

describe('formatCurrent', () => {
  it('shows 0.25 m/s as 0,5 nd, not 0 nd', () => {
    expect(formatCurrent(0.25, DEFAULT_UNITS)).toBe('0,5 nd');
  });
  it('uses one decimal in m/s and km/h', () => {
    expect(formatCurrent(0.25, { ...DEFAULT_UNITS, speed: 'ms' })).toBe('0,3 m/s');
    expect(formatCurrent(0.25, { ...DEFAULT_UNITS, speed: 'kmh' })).toBe('0,9 km/h');
  });
  it('handles missing values', () => {
    expect(formatCurrent(null, DEFAULT_UNITS)).toBe('—');
  });
});
