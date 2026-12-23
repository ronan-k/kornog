import { describe, expect, it } from 'vitest';
import { estimateCost } from '../../src/data/point-client';
import { KM_PER_NM, pathLength, type LatLon } from '../../src/tools/geo';
import { FORECAST_MS, oceanEstimate, oceanPace, oceanSamples, reachKm, sailOcean, SURE_MS, type OceanSail } from '../../src/tools/ocean-plan';
import { defaultPrefs, resolvePolar, sailSettings } from '../../src/tools/polars';
import type { WindFn } from '../../src/tools/routing/wind';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 23, 14);
const PATH: LatLon[] = [{ lat: 36, lon: -6 }, { lat: 28, lon: -40 }, { lat: 25.8, lon: -80 }];
const TOTAL = pathLength(PATH);
const prefs = defaultPrefs();
const speed: OceanSail['speed'] = () => 5;
const steady = (until: number, kn = 15): WindFn => (_p, t) => (t < until ? { twsKn: kn, twd: 0 } : null);
const input = (over: Partial<OceanSail> = {}): OceanSail => ({ points: PATH, departureMs: T0, untilMs: T0 + FORECAST_MS, toKm: Infinity, speed, wind: steady(T0 + FORECAST_MS), dayOf: (ms) => String(Math.floor(ms / DAY)), ...over });

describe('the places whose weather is asked', () => {
  const reach = reachKm(T0, T0, { lowKn: 4, kn: 5, highKn: 6 });
  const samples = oceanSamples(PATH, reach);
  it('are few, close together first, and stop where the forecast does', () => {
    expect(samples.length).toBeLessThanOrEqual(25);
    const gaps = samples.slice(1).map((s, i) => s.distKm - samples[i].distKm);
    expect(gaps[0]).toBeLessThan(40 * KM_PER_NM);
    expect(gaps[gaps.length - 1]).toBeLessThan(200 * KM_PER_NM);
    expect(gaps.every((g, i) => i === 0 || g >= gaps[i - 1] - 1)).toBe(true);
    expect(samples[samples.length - 1].distKm).toBeLessThan(TOTAL);
  });
  it('cost less than half of what a hundred places did', () => {
    const cost = estimateCost({ locations: samples.length, variables: 5, days: 16 }) + estimateCost({ locations: 12, variables: 1, days: 16 });
    expect(cost).toBeLessThan(45);
  });
  it('reach the end of a route short enough', () => {
    const all = oceanSamples(PATH, TOTAL * 2);
    expect(all[all.length - 1].distKm).toBeCloseTo(TOTAL, 3);
  });
});

describe('sailing it with the forecast', () => {
  it('stops with the wind, and never supposes one', () => {
    const run = sailOcean(input({ wind: steady(T0 + 10 * DAY) }));
    expect(run.arrived).toBe(false);
    expect(run.endMs).toBeGreaterThan(T0 + 10 * DAY - HOUR);
    expect(run.endMs).toBeLessThanOrEqual(T0 + 10 * DAY);
    expect(run.km / KM_PER_NM).toBeCloseTo((5 * (run.endMs - T0)) / HOUR, 0);
  });
  it('waits in a calm instead of giving up', () => {
    const run = sailOcean(input({ speed: (_a, kn) => (kn < 2 ? 0 : 5), wind: (_p, t) => ({ twsKn: t < T0 + DAY ? 1 : 12, twd: 0 }) }));
    expect(run.calmH).toBeCloseTo(24, 0);
    expect(run.km).toBeGreaterThan(1000);
  });
  it('tells each day: the way made, the strongest wind, the gusts and the sea', () => {
    const run = sailOcean(input({ gust: () => 22, wave: (km) => (km < 500 ? 2 : null) }));
    expect(run.days[1]).toMatchObject({ maxWindKn: 15, maxGustKn: 22, maxWaveM: 2 });
    expect(run.days[1].km / KM_PER_NM).toBeCloseTo(120, 0);
    expect(run.days[run.days.length - 1].maxWaveM).toBeNull();
  });
  it('arrives when the forecast is long enough', () => {
    const run = sailOcean(input({ points: PATH.slice(0, 2), speed: () => 12 }));
    expect(run.arrived).toBe(true);
    expect(run.km).toBeCloseTo(pathLength(PATH.slice(0, 2)), 0);
  });
});

describe('the average speed supposed past the forecast', () => {
  it('is that of a cruising boat with her own polar, well under her best', () => {
    const pace = oceanPace(resolvePolar(prefs), sailSettings(prefs));
    expect(pace.kn).toBeGreaterThan(3.5);
    expect(pace.kn).toBeLessThan(7);
    expect(pace.lowKn).toBeLessThan(pace.kn);
    expect(pace.highKn).toBeGreaterThan(pace.kn);
  });
  it('is the one the sailor typed, when he did', () => {
    expect(oceanPace(6).kn).toBe(6);
  });
});

describe('the period of arrival', () => {
  const pace = oceanPace(5);
  it('widens with what is not forecast', () => {
    const run = sailOcean(input());
    const e = oceanEstimate({ totalKm: TOTAL, departureMs: T0, run, sureUntilMs: T0 + SURE_MS, pace });
    expect(e.end.fromMs).toBeLessThan(e.end.ms);
    expect(e.end.ms).toBeLessThan(e.end.toMs);
    expect(e.end.ms - T0).toBeCloseTo((TOTAL / KM_PER_NM / 5) * HOUR, -7);
    // Known to the hour while the forecast is good, then less and less
    const [near, far] = [e.at(200), e.at(run.km)];
    expect(near.toMs - near.fromMs).toBe(0);
    expect(far.toMs - far.fromMs).toBeGreaterThan(DAY);
    expect(e.end.toMs - e.end.fromMs).toBeGreaterThan(far.toMs - far.fromMs);
  });
  it('rests on the average alone when the departure is past the forecast', () => {
    const e = oceanEstimate({ totalKm: TOTAL, departureMs: T0, run: null, sureUntilMs: T0 - 30 * DAY, pace });
    expect(e.end.fromMs).toBeCloseTo(T0 + (TOTAL / KM_PER_NM / pace.highKn) * HOUR, -3);
    expect(e.end.toMs).toBeCloseTo(T0 + (TOTAL / KM_PER_NM / pace.lowKn) * HOUR, -3);
  });
});
