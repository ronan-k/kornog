import { describe, expect, it } from 'vitest';
import { attribute, runText, segmentAt, sourceText } from '../../src/panels/sources';

const T0 = Date.parse('2026-12-22T00:00:00Z') / 1000;
const time = Array.from({ length: 48 }, (_, i) => T0 + i * 3600);
const arome = time.map((_, i) => (i < 20 ? 5 + i / 100 : null));
const arpege = time.map((_, i) => 7 + i / 100);

describe('which model the automatic blend is made of', () => {
  // AROME for 20 h, three hours of blending, then ARPEGE
  const blend = time.map((_, i) => (i < 20 ? arome[i] : i < 23 ? 6.5 + i / 1000 : arpege[i]));
  const series = { meteofrance_arome_seamless: arome, meteofrance_arpege_europe: arpege };

  it('is read from exact equality, hour by hour', () => {
    const s = attribute(time, blend, series);
    expect(s.map((x) => x.label)).toEqual(['AROME', 'ARPEGE Europe']);
    expect(s[0].from).toBe(time[0]);
    // The hours blended between the two are not credited to the first
    expect(s[0].to).toBe(time[19]);
    expect(s[1].from).toBe(time[23]);
    expect(segmentAt(s, time[5])?.label).toBe('AROME');
    expect(segmentAt(s, time[21])).toBeNull();
  });

  it('is not guessed: a few equal values by chance name nobody', () => {
    const chance = blend.map((v, i) => (i % 9 === 0 ? v : (v ?? 0) + 0.5));
    expect(attribute(time, chance, series)).toEqual([]);
  });

  it('is told with its run and the hour it hands over', () => {
    const s = attribute(time, blend, series);
    const text = sourceText(s, { AROME: T0 + 3 * 3600 }, 'UTC');
    expect(text).toBe('AROME (run\u00a022/12, 03\u00a0UTC) jusqu’à mar. 22, 19 h, puis ARPEGE Europe');
    expect(runText(null)).toBe('');
  });
});
