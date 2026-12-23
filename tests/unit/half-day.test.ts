import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { defaultChoice, halfDays, rankSpots, rateHalfDay } from '../../src/panels/half-day';

const HOUR = 3600;
const at = (iso: string) => Date.parse(iso) / 1000;
// Wednesday
const T0 = at('2026-06-03T00:00:00Z');
const time = Array.from({ length: 240 }, (_, i) => T0 + i * HOUR);
const spot = (o: { wind?: number | null; gust?: number | null; wave?: number | null; rain?: number; tz?: string; day?: (h: number) => boolean } = {}) => {
  const { wind = 6, gust = 9, wave = 1, rain = 0, tz = 'UTC', day = (h) => h >= 5 && h < 21 } = o;
  return {
    forecast: { timezone: tz, utc_offset_seconds: 0, hourly: { time, wind_speed_10m: time.map(() => wind), wind_gusts_10m: time.map(() => gust), precipitation: time.map(() => rain), is_day: time.map((_, i) => Number(day(i % 24))) } },
    sea: wave === undefined ? null : { timezone: tz, utc_offset_seconds: 0, hourly: { time, wave_height: time.map(() => wave) } }
  };
};
const limits = DEFAULT_WINDOW_LIMITS;
const now = at('2026-06-03T09:00:00Z');
const rate = (s: unknown, half: 'am' | 'pm' = 'pm', day = '2026-06-03') => rateHalfDay(s as never, limits, { day, half }, now);

describe('half-days on offer', () => {
  it('are today, tomorrow and the weekend, each once', () => {
    expect(halfDays(now, 'UTC').map((d) => [d.label, d.day])).toEqual([['Aujourd’hui', '2026-06-03'], ['Demain', '2026-06-04'], ['Sam. 6', '2026-06-06'], ['Dim. 7', '2026-06-07']]);
    expect(halfDays(at('2026-06-05T09:00:00Z'), 'UTC').map((d) => d.label)).toEqual(['Aujourd’hui', 'Demain', 'Dim. 7']);
    expect(halfDays(at('2026-06-07T09:00:00Z'), 'UTC').map((d) => d.day)).toEqual(['2026-06-07', '2026-06-08', '2026-06-13', '2026-06-14']);
  });
  it('leave out what is over', () => {
    expect(halfDays(at('2026-06-03T14:00:00Z'), 'UTC')[0].halves).toEqual(['pm']);
    expect(halfDays(at('2026-06-03T18:00:00Z'), 'UTC')[0].label).toBe('Demain');
  });
  it('start with the first one that is worth going out for', () => {
    expect(defaultChoice(now, 'UTC')).toEqual({ day: '2026-06-03', half: 'am' });
    expect(defaultChoice(at('2026-06-03T12:10:00Z'), 'UTC')).toEqual({ day: '2026-06-03', half: 'pm' });
    expect(defaultChoice(at('2026-06-03T17:10:00Z'), 'UTC')).toEqual({ day: '2026-06-04', half: 'am' });
  });
});

describe('a spot over a half-day', () => {
  it('says the wind, gusts and sea of those hours, and how many fit', () => {
    expect(rate(spot())).toMatchObject({ kind: 'good', text: '5 h favorables', wind: [6, 6], gust: 9, wave: 1, score: 1 });
  });
  it('counts the hours of the spot, not those of the phone', () => {
    // 13 h to 18 h in Auckland (UTC+12) is 01 h to 06 h UTC, over for the 3rd: the 4th
    const s = spot({ tz: 'Pacific/Auckland', day: () => true });
    s.forecast.hourly.wind_speed_10m = time.map((t) => (t >= at('2026-06-04T01:00:00Z') && t < at('2026-06-04T06:00:00Z') ? 7 : 1));
    expect(rate(s, 'pm', '2026-06-04')).toMatchObject({ wind: [7, 7], kind: 'good' });
  });
  it('does not blame a spot for the hours before sunrise', () => {
    expect(rate(spot({ day: (h) => h >= 10 && h < 17 }), 'am', '2026-06-04')).toMatchObject({ kind: 'good', text: '3 h favorables' });
  });
  it('tells too calm from too strong', () => {
    expect(rate(spot({ wind: 1, gust: 2 }))).toMatchObject({ kind: 'calm', text: 'trop peu de vent' });
    expect(rate(spot({ gust: 20 }))).toMatchObject({ kind: 'danger', text: 'trop fort : rafales' });
  });
  it('never judges a sea it does not know, but still says the wind is too strong', () => {
    expect(rate({ ...spot(), sea: null })).toMatchObject({ kind: 'unknown', text: 'vagues inconnues', wave: null, score: 0 });
    expect(rate({ ...spot({ wind: 20, gust: 25 }), sea: null })).toMatchObject({ kind: 'danger' });
  });
  it('is unknown past the end of the data', () => {
    expect(rate(spot(), 'am', '2026-07-01')).toMatchObject({ kind: 'unknown', text: 'pas de prévision', wind: null, gust: null });
    expect(rate(spot({ wind: null }))).toMatchObject({ kind: 'unknown', wind: null });
  });
});

describe('where to sail', () => {
  it('orders by fit, then calm before strong, the unknown last', () => {
    const half = spot();
    half.forecast.hourly.wind_gusts_10m = time.map((_, i) => (i % 24 >= 15 ? 20 : 9));
    const all = { strong: spot({ gust: 20 }), unknown: { ...spot(), sea: null }, half, calm: spot({ wind: 1, gust: 2 }), good: spot() };
    const order = rankSpots(Object.entries(all).map(([name, s]) => ({ name, rating: rate(s) }))).map((x) => x.name);
    expect(order).toEqual(['good', 'half', 'calm', 'strong', 'unknown']);
  });
});
