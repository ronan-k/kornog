import { describe, expect, it, vi } from 'vitest';
import { checkModels, checkStation, hourlyMeans, type ModelHours } from '../../src/data/model-check';
import { createObservationClient, type Reading, type Station } from '../../src/data/observations';

const KN = 1852 / 3600;
const NOW = Date.parse('2026-12-23T09:10:00Z') / 1000;
const H0 = NOW - 600;
/** Hours 3:00 to 11:00 UTC, two of them still to come. */
const TIME = Array.from({ length: 9 }, (_, i) => H0 + (i - 6) * 3600);
const readings = (kn: number, over: Partial<Reading> = {}, hours = 7): Reading[] => Array.from({ length: hours * 2 }, (_, i) => ({ time: NOW - 300 - i * 1800, speed: kn * KN, gust: null, direction: 270, ...over })).reverse();
const model = (api: string, kn: number | null | (number | null)[], dir: number | null = 270): ModelHours => ({ api, speed: TIME.map((_, i) => { const v = Array.isArray(kn) ? kn[i] : kn; return v === null ? null : v * KN; }), dir: TIME.map(() => dir) });
const check = (models: ModelHours[], r = readings(12)) => checkModels({ time: TIME, models, readings: r, now: NOW });
const kn = (v: number) => Math.round((v / KN) * 10) / 10;

describe('the measured hours', () => {
  it('averages the readings within half an hour of the hour', () => {
    const r = [-1700, 0, 1700, 1900].map((d, i) => ({ time: H0 + d, speed: [2, 4, 6, 50][i], gust: null, direction: 270 }));
    expect(hourlyMeans(r, [H0])[0]!.speed).toBe(4);
  });
  it('averages directions across north', () => {
    const r = [350, 10].map((direction, i) => ({ time: H0 + i, speed: 5, gust: null, direction }));
    expect(Math.cos((hourlyMeans(r, [H0])[0]!.dir! * Math.PI) / 180)).toBeCloseTo(1);
  });
  it('leaves an hour without a reading unknown', () => {
    expect(hourlyMeans([], [H0])).toEqual([null]);
  });
});

describe('models against a station', () => {
  it('names the one clearly closer, and gives error and bias', () => {
    const c = check([model('a', 14), model('b', 17)])!;
    expect(c.hours).toBe(6);
    expect(c.closest).toEqual(['a']);
    expect(c.models.map((m) => [m.api, kn(m.error), kn(m.bias)])).toEqual([['a', 2, 2], ['b', 5, 5]]);
  });
  it('an error that changes sign does not cancel out', () => {
    const m = check([model('a', [0, 8, 16, 8, 16, 8, 16, 0, 0]), model('b', 12)])!.models[0];
    expect(kn(m.error)).toBe(4);
    expect(kn(m.bias)).toBe(0);
  });
  it('keeps no winner under a knot and a half of difference', () => {
    expect(check([model('a', 12.5), model('b', 13.9)])!.closest).toEqual(['a', 'b']);
  });
  it('keeps no winner when both are far off, even two knots apart', () => {
    expect(check([model('a', 20), model('b', 22)])!.closest).toEqual(['a', 'b']);
  });
  it('sets apart only the models clearly further than the best', () => {
    expect(check([model('far', 20), model('a', 13), model('b', 13.5)])!.closest).toEqual(['a', 'b']);
  });
  it('ignores the hours still to come', () => {
    expect(kn(check([model('a', [12, 12, 12, 12, 12, 12, 12, 40, 40]), model('b', 17)])!.models[0].error)).toBe(0);
  });
  it('says nothing under four hours measured', () => {
    expect(check([model('a', 12), model('b', 17)], readings(12, {}, 3))).toBeNull();
  });
  it('compares every model over the same hours and leaves out one that has too few', () => {
    const c = check([model('a', [null, null, null, 12, 12, 12, 12, 12, 12]), model('b', 17), model('none', null)])!;
    expect(c.hours).toBe(4);
    expect(c.models.map((m) => m.api)).toEqual(['a', 'b']);
  });
  it('tells a direction wrong by 30° or more, with its side', () => {
    const c = check([model('a', 12, 230), model('b', 12, 295)])!;
    expect(Math.round(c.models[0].turn!)).toBe(-40);
    expect(c.models[1].turn).toBeNull();
  });
  it('says nothing of the direction under 8 knots', () => {
    expect(check([model('a', 12, 180)], readings(7))!.models[0].turn).toBeNull();
  });
});

describe('the station to compare with', () => {
  const at = { lat: 48.36, lon: -4.52 };
  const s = (over: Partial<Station>): Station => ({ id: 'x', name: 'X', provider: 'ffvl', lat: 48.37, lon: -4.52, alt: 5, peak: false, tz: 'Europe/Paris', time: NOW - 300, direction: 270, speed: 5, gust: null, ...over });
  it('takes the nearest that is fresh, low and within 15 km', () => {
    expect(checkStation([s({ id: 'old', time: NOW - 2400 }), s({ id: 'high', lat: 48.4, alt: 300 }), s({ id: 'ok', lat: 48.45 })], at, NOW)?.id).toBe('ok');
  });
  it('is none beyond 15 km', () => {
    expect(checkStation([s({ lat: 48.5 })], at, NOW)).toBeNull();
  });
});

it('the station service gives more hours when asked', async () => {
  const body = [1, 5].map((h) => ({ _id: NOW - h * 3600, 'w-avg': 20, 'w-max': 25, 'w-dir': 270 }));
  const fetcher = vi.fn(async (_url: string) => new Response(JSON.stringify(body)));
  const client = createObservationClient(fetcher, () => NOW * 1000);
  expect(await client.history('a')).toHaveLength(1);
  expect(await client.history('a', 7 * 3600)).toHaveLength(2);
  expect(fetcher.mock.calls[1][0]).toContain('duration=25200');
});
