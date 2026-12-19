import { describe, expect, it } from 'vitest';
import { nightIntervals, solarElevation } from '../../src/timeline/sun';

describe('solar elevation', () => {
  it('is high at solar noon in Paris near the summer solstice', () => {
    // 21 June, ~11:50 UTC is solar noon at 2.35° E; max elevation ≈ 90 − 48.86 + 23.44 = 64.6°
    const el = solarElevation(new Date('2026-06-21T11:50:00Z'), 48.86, 2.35);
    expect(el).toBeGreaterThan(63.5);
    expect(el).toBeLessThan(65.5);
  });

  it('is below the horizon at midnight in Paris in winter', () => {
    expect(solarElevation(new Date('2026-12-21T00:00:00Z'), 48.86, 2.35)).toBeLessThan(-50);
  });

  it('finds one night of about 16 h around the winter solstice in Paris', () => {
    const from = Date.parse('2026-12-21T12:00:00Z');
    const nights = nightIntervals(from, from + 24 * 3_600_000, 48.86, 2.35);
    expect(nights).toHaveLength(1);
    const hours = (nights[0][1] - nights[0][0]) / 3_600_000;
    // Sunset ~15:56 UTC, sunrise ~07:42 UTC: ~15.8 h of night
    expect(hours).toBeGreaterThan(15.3);
    expect(hours).toBeLessThan(16.3);
  });
});
