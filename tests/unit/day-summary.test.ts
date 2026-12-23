import { describe, expect, it } from 'vitest';
import { currentIndex, daySentence, nextTides, rainSpells, seaState, summaryScope, sunEvents, windTrend, type SummaryFormat } from '../../src/panels/day-summary';

const H = 3600;
const TZ = 'Europe/Paris';
const MIDNIGHT = Date.parse('2026-12-21T23:00:00Z') / 1000;
const times = (n: number) => Array.from({ length: n }, (_, i) => MIDNIGHT + i * H);
const f: SummaryFormat = { speed: (v) => `${Math.round(v)} m/s`, rain: (v) => `${v.toFixed(1)} mm` };
const series = (over: Partial<Parameters<typeof daySentence>[0]> = {}, n = 48) => ({
  time: times(n),
  wind: Array<number | null>(n).fill(6),
  gust: Array<number | null>(n).fill(8),
  dir: Array<number | null>(n).fill(315),
  rain: Array<number | null>(n).fill(0),
  ...over
});

describe('current hour', () => {
  it('is the nearest hour that has wind', () => {
    const wind = [1, null, 3, 4];
    expect(currentIndex(times(4), wind, MIDNIGHT + 0.9 * H)).toBe(0);
    expect(currentIndex(times(4), wind, MIDNIGHT + 2.6 * H)).toBe(3);
  });
  it('is -1 when the forecast does not reach now', () => {
    expect(currentIndex(times(4), [1, 2, 3, 4], MIDNIGHT + 30 * H)).toBe(-1);
  });
});

describe('scope of the sentence', () => {
  it('runs to midnight in the day, to the next midnight late in the evening', () => {
    expect(summaryScope(MIDNIGHT + 9.6 * H, TZ)).toEqual({ start: MIDNIGHT + 9 * H, end: MIDNIGHT + 24 * H, label: 'Aujourd’hui' });
    expect(summaryScope(MIDNIGHT + 21 * H, TZ)).toEqual({ start: MIDNIGHT + 21 * H, end: MIDNIGHT + 48 * H, label: 'Ce soir et demain' });
  });
});

describe('wind trend', () => {
  const at = (v: number[]) => v.map((x, i) => ({ t: i * H, v: x }));
  it('is steady when the change is too small to matter', () => {
    expect(windTrend(at([6, 6.5, 7, 6.2, 6]))?.kind).toBe('steady');
  });
  it('names a rise and a fall', () => {
    expect(windTrend(at([3, 4, 5, 6, 8, 9]))).toMatchObject({ kind: 'rising', from: 3, to: 9 });
    expect(windTrend(at([9, 8, 6, 5, 4, 3]))).toMatchObject({ kind: 'falling', from: 9, to: 3 });
  });
  it('names a peak and a lull with their hour', () => {
    expect(windTrend(at([3, 5, 8, 10, 8, 5, 3]))).toMatchObject({ kind: 'peak', extreme: { t: 3 * H, v: 10 } });
    expect(windTrend(at([10, 8, 5, 3, 5, 8, 10]))).toMatchObject({ kind: 'dip', extreme: { t: 3 * H, v: 3 } });
  });
  it('is null without data', () => {
    expect(windTrend([])).toBeNull();
  });
});

describe('rain spells', () => {
  it('start an hour before the first wet value: rain is the total of the hour before', () => {
    const rain = Array<number | null>(24).fill(0);
    rain[17] = 1;
    rain[18] = 2;
    expect(rainSpells(times(24), rain, MIDNIGHT, MIDNIGHT + 24 * H)).toEqual([{ start: MIDNIGHT + 16 * H, end: MIDNIGHT + 18 * H, total: 3 }]);
  });
  it('merge across a single dry hour', () => {
    const rain = Array<number | null>(24).fill(0);
    rain[5] = 1;
    rain[7] = 1;
    expect(rainSpells(times(24), rain, MIDNIGHT, MIDNIGHT + 24 * H)).toHaveLength(1);
  });
});

describe('the sentence of the day', () => {
  const now = MIDNIGHT + 9 * H;
  it('says steady wind, no gust worth a mention twice, no rain', () => {
    expect(daySentence(series(), now, TZ, f)).toBe('Vent de NO stable autour de 6 m/s. Rafales jusqu’à 8 m/s. Pas de pluie prévue.');
  });
  it('tells the peak with its hour, the strongest gust, the turn and the rain window', () => {
    const wind = Array.from({ length: 48 }, (_, i) => (i <= 15 ? 3 + Math.max(0, i - 9) : Math.max(4, 9 - (i - 15))));
    const gust = wind.map((v) => v + 3);
    gust[19] = 16;
    const dir = Array.from({ length: 48 }, (_, i) => (i < 16 ? 315 : 225));
    const rain = Array<number | null>(48).fill(0);
    rain[18] = 1.5;
    rain[19] = 2.7;
    expect(daySentence(series({ wind, gust, dir, rain }), now, TZ, f)).toBe(
      'Vent de NO tournant SO, de 3 m/s fraîchissant à 9 m/s vers 15 h, puis mollissant à 4 m/s. Rafales jusqu’à 16 m/s vers 19 h. Pluie de 17 h à 19 h (4.2 mm).'
    );
  });
  it('a wind that turns and comes back says the turn and its hour (persona re-test: « stable » with NO at midday)', () => {
    const dir = Array.from({ length: 48 }, (_, i) => (i >= 12 && i <= 13 ? 315 : 250));
    expect(daySentence(series({ dir }), now, TZ, f)).toBe('Vent d’OSO tournant NO vers 12 h, puis OSO, stable autour de 6 m/s. Rafales jusqu’à 8 m/s. Pas de pluie prévue.');
  });
  it('elides « de » before a vowel: d’O, d’ENE', () => {
    expect(daySentence(series({ dir: Array<number>(48).fill(270) }), now, TZ, f)).toMatch(/^Vent d’O stable/);
    expect(daySentence(series({ dir: Array<number>(48).fill(68) }), now, TZ, f)).toMatch(/^Vent d’ENE stable/);
  });
  it('says when data are missing instead of calling it calm or dry', () => {
    const none = Array<number | null>(48).fill(null);
    expect(daySentence(series({ wind: none, gust: none, dir: none, rain: none }), now, TZ, f)).toBe('Vent : données manquantes. Rafales : données manquantes. Pluie : données manquantes.');
  });
  it('leaves the rain out while it is still loading', () => {
    expect(daySentence(series({ rain: null }), now, TZ, f)).toBe('Vent de NO stable autour de 6 m/s. Rafales jusqu’à 8 m/s.');
  });
  it('does not promise a dry day when part of the rain data is missing', () => {
    const rain = Array<number | null>(48).fill(0);
    rain[20] = null;
    expect(daySentence(series({ rain }), now, TZ, f)).toContain('Pluie : données incomplètes');
  });
  it('says when a mildly varying wind is strongest', () => {
    const wind = Array.from({ length: 48 }, (_, i) => (i === 12 || i === 13 ? 7 : i > 18 ? 4 : 5.5));
    expect(daySentence(series({ wind }), now, TZ, f)).toContain('entre 4 m/s et 7 m/s, au plus fort vers 12 h');
  });
  it('does not name a start already past when it rains on and off', () => {
    const rain = Array<number | null>(48).fill(0);
    for (const i of [10, 14, 18]) rain[i] = 0.2;
    expect(daySentence(series({ rain }), now, TZ, f)).toContain('Pluie par moments jusqu’à 18 h (0.6 mm)');
  });
  it('names tomorrow’s hours', () => {
    const gust = Array<number | null>(48).fill(8);
    gust[30] = 20;
    expect(daySentence(series({ gust }), MIDNIGHT + 21 * H, TZ, f)).toContain('Rafales jusqu’à 20 m/s vers demain 6 h');
  });
});

describe('sun', () => {
  it('finds sunrise and sunset in Brest at the winter solstice within a few minutes', () => {
    const [rise, set] = sunEvents(MIDNIGHT, 24, 48.38, -4.49);
    expect(rise.kind).toBe('rise');
    expect(Math.abs(rise.t - Date.parse('2026-12-22T08:07:00Z') / 1000)).toBeLessThan(5 * 60);
    expect(set.kind).toBe('set');
    expect(Math.abs(set.t - Date.parse('2026-12-22T16:25:00Z') / 1000)).toBeLessThan(5 * 60);
  });
  it('is empty in the polar night', () => {
    expect(sunEvents(MIDNIGHT, 24, 80, 15)).toEqual([]);
  });
});

describe('tides and sea state', () => {
  it('gives the next high and low water after now', () => {
    const e = (kind: 'high' | 'low', h: number) => ({ kind, t: MIDNIGHT + h * H, h: 0 });
    const { high, low } = nextTides([e('high', 4), e('low', 10), e('high', 16), e('low', 22)], MIDNIGHT + 9 * H);
    expect(low!.t).toBe(MIDNIGHT + 10 * H);
    expect(high!.t).toBe(MIDNIGHT + 16 * H);
  });
  it('has none without data', () => {
    expect(nextTides([], MIDNIGHT)).toEqual({ high: null, low: null });
  });
  it('uses the French sea-state scale', () => {
    expect(seaState(0.05)).toBe('calme');
    expect(seaState(0.4)).toBe('belle');
    expect(seaState(1)).toBe('peu agitée');
    expect(seaState(2)).toBe('agitée');
    expect(seaState(3)).toBe('forte');
    expect(seaState(5)).toBe('très forte');
    expect(seaState(7)).toBe('grosse');
    expect(seaState(10)).toBe('très grosse');
    expect(seaState(15)).toBe('énorme');
  });
});
