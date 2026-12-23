import { describe, expect, it } from 'vitest';
import { directionSpread } from '../../src/panels/model-wind';
import { bulletinText, fromCompass, type SeaDay } from '../../src/panels/sailing';
import { CAUTIOUS_LIMITS, classifyHour, dayReason, DEFAULT_WINDOW_LIMITS, nogoKind, type HourSample } from '../../src/panels/window';

const kt = (v: number) => v / 1.943844;
const day = (d: string, over: Partial<SeaDay>): SeaDay => ({ day: d, windMin: 3, windMax: 6, gustMax: 9, gustDay: 9, gustNight: null, windDirs: [270], force: 4, forceDay: 4, waveMax: 1, swellMax: 1, swellPeriod: 9, swellFrom: 270, ...over });
const f = { speed: (v: number) => `${Math.round(v * 1.943844)} nd`, day: (d: string) => d };

describe('sailing bulletin sentence', () => {
  it('never says « no force 7 » without the strong gusts', () => {
    const t = bulletinText([day('A', {}), day('B', { force: 6, gustMax: kt(47) })], f);
    expect(t).toBe('Rafales jusqu’à 47 nd (B), alors que le vent moyen reste sous la force 7.');
  });
  it('gives the strongest gust even on calm days', () => {
    expect(bulletinText([day('A', { gustMax: kt(18) })], f)).toBe('Pas de force 7 prévue en vent moyen ; rafales jusqu’à 18 nd (A).');
  });
  it('says when gusts are unknown', () => {
    expect(bulletinText([day('A', { gustMax: null })], f)).toContain('rafales inconnues');
  });
  it('keeps the special-bulletin threshold first, gusts included', () => {
    const t = bulletinText([day('A', { force: 8, gustMax: kt(50) })], f);
    expect(t).toMatch(/^Force 7 ou plus prévue le A/);
    expect(t).toContain('50 nd');
  });
});

describe('why an hour is out of the limits', () => {
  const s = (over: Partial<HourSample>): HourSample => ({ t: 0, wind: kt(12), gust: kt(16), wave: 1, rain: 0, day: true, ...over });
  const kind = (over: Partial<HourSample>) => nogoKind(classifyHour(s(over), DEFAULT_WINDOW_LIMITS).blockers);
  it('too little wind is not a danger', () => {
    expect(kind({ wind: kt(4), gust: kt(8) })).toBe('calm');
    expect(kind({ gust: kt(40) })).toBe('danger');
    expect(kind({ wave: 4 })).toBe('danger');
  });
  it('danger wins over everything else, a calm hour with a rough sea included', () => {
    expect(kind({ wind: kt(4), wave: 4 })).toBe('danger');
    expect(kind({ day: false, gust: kt(40) })).toBe('danger');
    expect(kind({ gust: null })).toBe('missing');
  });
  it('is said for the day, from its daylight hours', () => {
    const v = (list: Partial<HourSample>[]) => list.map((o) => classifyHour(s(o), DEFAULT_WINDOW_LIMITS));
    expect(dayReason(v([{ day: false }, { day: false }, { day: false }, { wind: kt(4) }, { wind: kt(5) }]))).toBe('trop calme');
    expect(dayReason(v([{ gust: kt(40) }, { gust: kt(41) }, { wind: kt(4) }]))).toBe('trop fort : rafales');
    expect(dayReason(v([{}, {}, { gust: kt(40) }]))).toBe('2 h favorables, sinon trop fort : rafales');
  });
  it('the cautious profile is stricter on every danger, and accepts lighter wind', () => {
    for (const k of ['windMax', 'gustMax', 'waveMax', 'rainMax', 'windMin'] as const) expect(CAUTIOUS_LIMITS[k]).toBeLessThan(DEFAULT_WINDOW_LIMITS[k]);
  });
});

describe('wind directions', () => {
  it('spread across north without counting the long way round', () => {
    expect(directionSpread([350, 10, 20])).toBe(30);
    expect(directionSpread([90])).toBe(0);
    expect(directionSpread([0, 120, 240])).toBe(240);
  });
  it('are written in French', () => {
    expect([270, 0, 90, 315].map(fromCompass)).toEqual(['d’O', 'de N', 'd’E', 'de NO']);
  });
});
