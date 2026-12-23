import { describe, expect, it } from 'vitest';
import { daySamples, dayOutlooks, dayWind, turnText, type DaySample } from '../../src/panels/day-outlook';
import { DEFAULT_WINDOW_LIMITS, type WindowLimits } from '../../src/panels/window';

const HOUR = 3600;
const kt = (v: number) => v / 1.943844;
// Friday 25 December 2026, 00:00 UTC
const T0 = Date.parse('2026-12-25T00:00:00Z') / 1000;
const sample = (h: number, over: Partial<DaySample> = {}): DaySample => ({ t: T0 + h * HOUR, wind: kt(12), gust: kt(16), wave: 0.8, rain: 0, day: h % 24 >= 9 && h % 24 < 17, dir: 270, ...over });
const day = (over: (h: number) => Partial<DaySample> = () => ({})) => Array.from({ length: 24 }, (_, h) => sample(h, over(h)));
const one = (s: DaySample[], l: WindowLimits = DEFAULT_WINDOW_LIMITS) => dayOutlooks(s, l, 'UTC')[0];

describe('the word of a day', () => {
  it('is « bon » when the whole daylight fits', () => {
    expect(one(day())).toMatchObject({ kind: 'good', word: 'bon', reason: '8 h favorables' });
  });

  it('gives the hours when a part of the day fits', () => {
    const o = one(day((h) => (h >= 13 ? { wind: kt(5), gust: kt(7) } : {})));
    expect(o).toMatchObject({ kind: 'part', word: '9–13 h', tail: '' });
  });

  it('never hides a gale beside good hours', () => {
    const o = one(day((h) => (h >= 13 ? { wind: kt(28), gust: kt(40) } : {})));
    expect(o).toMatchObject({ kind: 'part', word: '9–13 h', tail: 'sinon fort' });
  });

  it('says too calm, never a refusal, when the wind is only too light', () => {
    const o = one(day(() => ({ wind: kt(5), gust: kt(8) })));
    expect(o).toMatchObject({ kind: 'calm', word: 'trop calme', reason: 'trop calme' });
  });

  it('says too strong as soon as an hour is and no outing fits', () => {
    expect(one(day((h) => (h === 12 ? { wind: kt(28), gust: kt(36) } : { wind: kt(5), gust: kt(8) })))).toMatchObject({ kind: 'danger', word: 'trop fort', brief: 'fort' });
  });

  it('names the sea when it alone is too strong: « fort » over 7 knots would be read as the wind', () => {
    expect(one(day(() => ({ wind: kt(7), gust: kt(10), wave: 2.6 })))).toMatchObject({ kind: 'danger', word: 'mer trop forte', brief: 'mer' });
  });

  it('names the gusts when the mean wind fits: « fort » over 12–15 knots says nothing', () => {
    expect(one(day(() => ({ gust: kt(30) })))).toMatchObject({ kind: 'danger', word: 'rafales trop fortes', brief: 'rafales' });
  });

  it('names what lasts longest when the sea and the gusts are both too strong', () => {
    expect(one(day((h) => ({ wave: 2.6, gust: kt(h === 12 ? 30 : 16) })))).toMatchObject({ brief: 'mer' });
    expect(one(day((h) => ({ wave: h === 12 ? 2.6 : 1, gust: kt(30) })))).toMatchObject({ brief: 'rafales' });
  });

  it('never calls good a day whose sea is unknown', () => {
    expect(one(day(() => ({ wave: null })))).toMatchObject({ kind: 'unknown', word: 'inconnu' });
  });

  it('says borderline when every hour is close to a limit', () => {
    expect(one(day(() => ({ wind: kt(19) })))).toMatchObject({ kind: 'near', word: 'limite' });
  });

  it('tells a gale by night to who sails by night', () => {
    const gale = day((h) => (h >= 20 ? { wind: kt(30), gust: kt(45) } : {}));
    const night = { ...DEFAULT_WINDOW_LIMITS, daylightOnly: false };
    expect(one(gale, night)).toMatchObject({ kind: 'good', reason: '8 h favorables, trop fort la nuit' });
    expect(one(gale).reason).toBe('8 h favorables');
  });
});

describe('the wind of a day', () => {
  it('is the one of daylight, and the stronger gusts of the night are told apart', () => {
    const w = dayWind(day((h) => (h < 6 ? { wind: kt(25), gust: kt(38) } : { wind: kt(4 + (h % 3)), gust: kt(9) })))!;
    expect(w.wind!.map((v) => Math.round(v * 1.943844))).toEqual([4, 6]);
    expect(Math.round(w.gust! * 1.943844)).toBe(9);
    expect(Math.round(w.nightGust! * 1.943844)).toBe(38);
  });

  it('says nothing of a night that blows like the day', () => {
    expect(dayWind(day())!.nightGust).toBeNull();
  });

  it('writes a shift as a shift, whatever the wind did by night', () => {
    expect(turnText(dayWind(day((h) => ({ dir: h < 9 ? 90 : h < 13 ? 180 : 292 })))!.dirs)).toBe('S puis ONO');
    expect(turnText(dayWind(day((h) => ({ dir: h < 9 ? 90 : 270 + h })))!.dirs)).toBe('ONO');
  });

  it('has no direction when none is known', () => {
    expect(turnText(dayWind(day(() => ({ dir: null })))!.dirs)).toBe('');
  });
});

describe('daySamples', () => {
  const time = Array.from({ length: 24 }, (_, i) => T0 + i * HOUR);
  const f = (is_day?: number[]) => ({ hourly: { time, wind_speed_10m: time.map(() => 6), wind_gusts_10m: time.map(() => 8), wind_direction_10m: time.map(() => 200), precipitation: time.map(() => 0), ...(is_day ? { is_day } : {}) } });

  it('works out the daylight from the sun when the answer has none', () => {
    const light = daySamples(f(), null, { lat: 46.16, lon: -1.15 }, 0).filter((s) => s.day).map((s) => new Date(s.t * 1000).getUTCHours());
    // Sunrise 07:46, sunset 16:23 UTC at La Rochelle: whole hours of daylight only
    expect([light[0], light[light.length - 1]]).toEqual([8, 15]);
  });

  it('keeps the daylight of the answer when there is one, and the direction', () => {
    const s = daySamples(f(time.map((_, i) => Number(i >= 10 && i < 14))), null, { lat: 46.16, lon: -1.15 }, 0);
    expect(s.filter((x) => x.day).length).toBe(3);
    expect(s[0].dir).toBe(200);
  });
});
