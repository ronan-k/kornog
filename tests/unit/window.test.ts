import { describe, expect, it } from 'vitest';
import { classifyHour, DEFAULT_WINDOW_LIMITS, findWindows, limitingFactorSummary, samplesFromResponses, type HourSample, type WindowLimits } from '../../src/panels/window';

const H = 3600;
const T0 = Date.UTC(2026, 11, 19, 0, 0) / 1000;

const limits: WindowLimits = { windMin: 4, windMax: 10, gustMax: 13, waveMax: 2, rainMax: 1, durationH: 3, daylightOnly: false };
const good = { wind: 7, gust: 9, wave: 1, rain: 0, day: true };

function hours(n: number, over: (i: number) => Partial<Omit<HourSample, 't'>> = () => ({}), start = T0): HourSample[] {
  return Array.from({ length: n }, (_, i) => ({ t: start + i * H, ...good, ...over(i) }));
}

describe('classifyHour', () => {
  it('accepts values inside every limit', () => {
    expect(classifyHour({ t: 0, ...good }, limits).status).toBe('ok');
  });

  it('accepts values exactly on the limits', () => {
    const edge = { t: 0, wind: 4, gust: 13, wave: 2, rain: 1, day: true };
    expect(classifyHour(edge, limits).status).not.toBe('nogo');
    expect(classifyHour({ ...edge, wind: 10 }, limits).status).not.toBe('nogo');
  });

  it('rejects the smallest step past a limit and names it', () => {
    expect(classifyHour({ t: 0, ...good, wind: 10.01 }, limits)).toMatchObject({ status: 'nogo', blockers: ['windMax'] });
    expect(classifyHour({ t: 0, ...good, wind: 3.99 }, limits)).toMatchObject({ status: 'nogo', blockers: ['windMin'] });
    expect(classifyHour({ t: 0, ...good, gust: 13.01 }, limits).blockers).toEqual(['gust']);
    expect(classifyHour({ t: 0, ...good, wave: 2.01 }, limits).blockers).toEqual(['wave']);
    expect(classifyHour({ t: 0, ...good, rain: 1.01 }, limits).blockers).toEqual(['rain']);
  });

  it('flags a value within 10 % of an upper limit as marginal, and says which', () => {
    const r = classifyHour({ t: 0, ...good, gust: 12.5 }, limits);
    expect(r.status).toBe('marginal');
    expect(r.limiting).toBe('gust');
  });

  it('treats every missing value as not ok', () => {
    for (const k of ['wind', 'gust', 'wave', 'rain'] as const) {
      const r = classifyHour({ t: 0, ...good, [k]: null }, limits);
      expect(r.status, k).toBe('nogo');
      expect(r.blockers, k).toContain('missing');
    }
  });

  it('treats NaN as missing', () => {
    expect(classifyHour({ t: 0, ...good, wind: Number.NaN }, limits).blockers).toContain('missing');
  });

  it('blocks the night only when daylight is required, and unknown daylight counts as missing', () => {
    expect(classifyHour({ t: 0, ...good, day: false }, limits).status).toBe('ok');
    const l = { ...limits, daylightOnly: true };
    expect(classifyHour({ t: 0, ...good, day: false }, l).blockers).toEqual(['night']);
    expect(classifyHour({ t: 0, ...good, day: null }, l).blockers).toEqual(['missing']);
  });
});

describe('findWindows', () => {
  it('finds one window over a run that is long enough, with end after the last hour', () => {
    const data = hours(8, (i) => (i < 2 || i > 5 ? { wind: 20 } : {}));
    const { windows } = findWindows(data, limits);
    expect(windows).toHaveLength(1);
    expect(windows[0]).toMatchObject({ start: T0 + 2 * H, end: T0 + 6 * H });
    expect(windows[0].hours).toHaveLength(4);
    expect(windows[0].score).toBeGreaterThan(0.9);
  });

  it('ignores runs shorter than the requested duration', () => {
    const data = hours(8, (i) => (i === 2 || i === 5 ? {} : { wind: 20 }));
    expect(findWindows(data, limits).windows).toEqual([]);
  });

  it('accepts a run of exactly the requested duration', () => {
    const data = hours(5, (i) => (i < 1 || i > 3 ? { wind: 20 } : {}));
    expect(findWindows(data, limits).windows).toHaveLength(1);
  });

  it('does not bridge a gap in time', () => {
    const a = hours(2);
    const b = hours(2, () => ({}), T0 + 3 * H);
    expect(findWindows([...a, ...b], limits).windows).toEqual([]);
  });

  it('never bridges a missing value', () => {
    const data = hours(7, (i) => (i === 3 ? { gust: null } : {}));
    const { windows } = findWindows(data, limits);
    // 3 hours before and 3 after the gap: both are long enough, neither contains it
    expect(windows).toHaveLength(2);
    for (const w of windows) expect(w.hours.every((x) => x.status !== 'nogo')).toBe(true);
  });

  it('ranks windows by score, then length, then start', () => {
    // first run: 3 hours with a marginal one; second run: 3 clean hours
    const data = hours(9, (i) => (i === 3 ? { wind: 20 } : i === 1 ? { gust: 12.8 } : {}));
    const { windows } = findWindows(data, { ...limits, durationH: 3 });
    expect(windows.map((w) => w.start)).toEqual([T0 + 4 * H, T0]);
    expect(windows[0].score).toBeGreaterThan(windows[1].score);
  });

  it('gives each hour in a window its limiting factor', () => {
    const { windows } = findWindows(hours(4, (i) => (i === 1 ? { gust: 12.8 } : {})), limits);
    expect(windows[0].hours[1].limiting).toBe('gust');
  });

  it('reports no window, and nothing but gaps, for an empty series', () => {
    expect(findWindows([], limits)).toEqual({ windows: [], blockers: [] });
  });

  it('with the night excluded, restricts windows to daylight hours', () => {
    const data = hours(12, (i) => ({ day: i >= 4 && i < 10 }));
    const { windows } = findWindows(data, { ...limits, daylightOnly: true, durationH: 4 });
    expect(windows).toHaveLength(1);
    expect(windows[0].start).toBe(T0 + 4 * H);
    expect(windows[0].end).toBe(T0 + 10 * H);
  });

  it('counts a run across the autumn DST change as continuous (25-hour local day)', () => {
    // Europe/Paris falls back on 2026-10-25 at 01:00 UTC: local 02:00 occurs twice
    const start = Date.UTC(2026, 9, 24, 22, 0) / 1000; // 00:00 local on the 25th
    const data = hours(26, () => ({}), start);
    const { windows } = findWindows(data, { ...limits, durationH: 24 });
    expect(windows).toHaveLength(1);
    expect(windows[0].hours).toHaveLength(26);
    expect(windows[0].end - windows[0].start).toBe(26 * H);
  });

  it('counts a run across the spring DST change as continuous (23-hour local day)', () => {
    const start = Date.UTC(2026, 2, 28, 23, 0) / 1000; // 00:00 local on 29 March
    const data = hours(23, () => ({}), start);
    expect(findWindows(data, { ...limits, durationH: 23 }).windows).toHaveLength(1);
  });

  it('sorts unsorted input by time', () => {
    const data = hours(4).reverse();
    expect(findWindows(data, limits).windows[0].start).toBe(T0);
  });
});

describe('which limit blocks most often', () => {
  it('counts blocking hours per factor, most frequent first', () => {
    const data = hours(10, (i) => (i < 7 ? { gust: 30 } : i < 9 ? { wave: 3 } : {}));
    const { blockers } = findWindows(data, { ...limits, durationH: 4 });
    expect(blockers[0]).toEqual({ factor: 'gust', hours: 7 });
    expect(blockers[1]).toEqual({ factor: 'wave', hours: 2 });
  });

  it('describes the main blocker in French with the limit in the user unit', () => {
    const data = hours(10, () => ({ gust: 30 }));
    const { windows, blockers } = findWindows(data, limits);
    expect(windows).toEqual([]);
    const fmt = { speed: (v: number) => `${Math.round(v * 1.943844)} nd`, wave: (v: number) => `${v} m`, rain: (v: number) => `${v} mm/h` };
    expect(limitingFactorSummary(blockers, limits, 10, fmt)).toBe('Aucun créneau : les rafales dépassent 25 nd la plupart du temps.');
  });

  it('says the data is missing when that is what blocks', () => {
    const data = hours(6, () => ({ wave: null }));
    const { blockers } = findWindows(data, limits);
    const fmt = { speed: (v: number) => String(v), wave: (v: number) => String(v), rain: (v: number) => String(v) };
    expect(limitingFactorSummary(blockers, limits, 6, fmt)).toMatch(/^Aucun créneau : des données manquent/);
  });

  it('uses « le plus souvent » when the blocker is not the majority', () => {
    const data = hours(10, (i) => (i % 3 === 0 ? { wave: 3 } : { wind: 2 }));
    const { blockers } = findWindows(data, limits);
    const fmt = { speed: (v: number) => `${v} nd`, wave: (v: number) => `${v} m`, rain: (v: number) => `${v} mm/h` };
    // wind below minimum in 6 of 10 hours: majority
    expect(limitingFactorSummary(blockers, limits, 10, fmt)).toContain('la plupart du temps');
    const data2 = hours(10, (i) => (i < 4 ? { wave: 3 } : i < 7 ? { wind: 2 } : { gust: 30 }));
    const b2 = findWindows(data2, limits).blockers;
    expect(limitingFactorSummary(b2, limits, 10, fmt)).toContain('le plus souvent');
  });

  it('tells what is too strong before what is merely calm, however rare', () => {
    const data = hours(10, (i) => (i < 2 ? { gust: 20, wave: 3 } : { wind: 2 }));
    const { blockers } = findWindows(data, limits);
    const fmt = { speed: (v: number) => `${v} ms`, wave: (v: number) => `${v} m`, rain: (v: number) => `${v} mm/h` };
    expect(limitingFactorSummary(blockers, limits, 10, fmt)).toBe('Aucun créneau : les rafales dépassent 13 ms (2 h), la mer dépasse 2 m (2 h), et le vent moyen reste sous 4 ms la plupart du temps.');
  });

  it('has sensible defaults: 8 to 20 kt, gusts 25 kt, sea 2 m, rain 1 mm/h, 4 h, daylight only', () => {
    expect(DEFAULT_WINDOW_LIMITS.windMin * 1.943844).toBeCloseTo(8, 1);
    expect(DEFAULT_WINDOW_LIMITS.windMax * 1.943844).toBeCloseTo(20, 1);
    expect(DEFAULT_WINDOW_LIMITS.gustMax * 1.943844).toBeCloseTo(25, 1);
    expect(DEFAULT_WINDOW_LIMITS).toMatchObject({ waveMax: 2, rainMax: 1, durationH: 4, daylightOnly: true });
  });
});

describe('samplesFromResponses', () => {
  const t = [T0, T0 + H, T0 + 2 * H];
  const forecast = { hourly: { time: t, wind_speed_10m: [5, 6, null], wind_gusts_10m: [8, 9, 9], precipitation: [0, 0.4, 0], is_day: [1, 1, 0] } };
  const marine = { hourly: { time: t, wave_height: [1, 1.5, 1.2] } };

  it('merges the forecast and the sea state hour by hour', () => {
    const s = samplesFromResponses(forecast, marine, 0);
    expect(s).toEqual([
      { t: T0, wind: 5, gust: 8, wave: 1, rain: 0, day: true },
      // Day at its start, night at the next hour: the hour ends in the dark, so it is not daylight
      { t: T0 + H, wind: 6, gust: 9, wave: 1.5, rain: 0.4, day: false },
      { t: T0 + 2 * H, wind: null, gust: 9, wave: 1.2, rain: 0, day: false }
    ]);
  });

  it('matches by timestamp, not by position, when the sea series starts later', () => {
    const late = { hourly: { time: t.slice(1), wave_height: [1.5, 1.2] } };
    const s = samplesFromResponses(forecast, late, 0);
    expect(s[0].wave).toBeNull();
    expect(s[1].wave).toBe(1.5);
  });

  it('leaves the sea state missing when there is no marine response (inland point)', () => {
    expect(samplesFromResponses(forecast, null, 0).every((x) => x.wave === null)).toBe(true);
  });

  it('drops hours already over', () => {
    const s = samplesFromResponses(forecast, marine, T0 + H + 1200);
    expect(s.map((x) => x.t)).toEqual([T0 + H, T0 + 2 * H]);
  });

  it('turns absent or non-numeric fields into missing values', () => {
    const s = samplesFromResponses({ hourly: { time: [T0], wind_speed_10m: ['x' as unknown as number] } }, null, 0);
    expect(s[0]).toEqual({ t: T0, wind: null, gust: null, wave: null, rain: null, day: null });
  });
});
