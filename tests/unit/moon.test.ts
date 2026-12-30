import { describe, expect, it } from 'vitest';
import { moonAt, moonName } from '../../src/data/moon';

const utc = (s: string) => Date.parse(s) / 1000;
const BREST = [48.38, -4.49] as const;

describe('moon', () => {
  it('names the full and the new moon of published dates', () => {
    // Full moon 3 January 2026 10:03 UTC, new moon 18 January 2026 19:52 UTC (USNO)
    expect(moonAt(...BREST, utc('2026-01-03T10:00:00Z')).lit).toBe(100);
    expect(moonAt(...BREST, utc('2026-01-18T20:00:00Z')).lit).toBe(0);
  });

  it('gives the eight names around the cycle', () => {
    const names = [0, 0.12, 0.25, 0.37, 0.5, 0.62, 0.75, 0.88, 0.995].map(moonName);
    expect(new Set(names).size).toBe(8);
    expect(names[8]).toBe(names[0]);
  });

  it('rises and sets within the day', () => {
    const now = utc('2026-01-03T10:00:00Z');
    const { rise, set } = moonAt(...BREST, now);
    // A full moon rises about sunset and sets about sunrise
    expect(new Date(rise! * 1000).getUTCHours()).toBeGreaterThanOrEqual(14);
    expect(new Date(rise! * 1000).getUTCHours()).toBeLessThanOrEqual(17);
    expect(set).not.toBeNull();
  });
});
