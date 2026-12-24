import { describe, expect, it } from 'vitest';
import { clockGap } from '../../src/data/day';
import { clockGapWords } from '../../src/panels/today';

const WINTER = Date.UTC(2026, 11, 24, 6) / 1000;
/** Clocks have changed in America, not yet in Europe. */
const MARCH = Date.UTC(2027, 2, 20, 12) / 1000;

describe('a place whose clock is not the one of the phone', () => {
  it('counts the minutes between the two clocks at that moment', () => {
    expect(clockGap('America/New_York', WINTER, 'Europe/Paris')).toBe(-360);
    expect(clockGap('America/New_York', MARCH, 'Europe/Paris')).toBe(-300);
    expect(clockGap('Asia/Kolkata', WINTER, 'Europe/Paris')).toBe(270);
    expect(clockGap('Europe/Madrid', WINTER, 'Europe/Paris')).toBe(0);
    expect(clockGap('Pacific/Auckland', WINTER, 'America/Los_Angeles')).toBe(1260);
  });
  it('says it in a line, and nothing when they agree', () => {
    expect(clockGapWords(-360)).toBe('Heures du lieu : 6\u00a0h de moins que sur la frise.');
    expect(clockGapWords(270)).toContain('4\u00a0h\u00a030 de plus');
    expect(clockGapWords(0)).toBeNull();
  });
});
