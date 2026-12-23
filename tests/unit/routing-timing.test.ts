import { describe, expect, it } from 'vitest';
import type { Polar } from '../../src/tools/polars';
import { KM_PER_NM, haversine } from '../../src/tools/geo';
import { evaluateDeparture, judge, judgeDepartures, type DepartureEval, type DepartureLimits } from '../../src/tools/routing/departures';
import { gateMissed } from '../../src/tools/routing/gates';
import { fittingDeparture, latestDeparture } from '../../src/tools/routing/timing';
import type { WindFn } from '../../src/tools/routing/wind';

const MIN = 60_000;
const H = 60 * MIN;
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const LIMITS: DepartureLimits = { windMaxKn: 20, gustMaxKn: 28, waveMaxM: 2, daylightOnly: false };
// Douarnenez side to Audierne side, southbound through the Raz de Sein; neap tides around 17 December 2026
const RAZ = [{ lat: 48.2, lon: -4.76 }, { lat: 47.9, lon: -4.77 }];
const OPEN = [{ lat: 47.4, lon: -3.4 }, { lat: 47.4, lon: -3.0 }];
const T0 = Date.UTC(2026, 11, 17, 0, 0);
const westerly: WindFn = () => ({ twsKn: 12, twd: 270 });
const sailing = (points: typeof RAZ, wind: WindFn = westerly) => (dep: number): DepartureEval => evaluateDeparture({ points, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind }, dep, () => 18, [0, 10], () => 1);
const now = { yieldFn: () => Promise.resolve() };

describe('a departure judged on its passes', () => {
  it('the wrong hour at a pass forbids recommending it', () => {
    const evals = Array.from({ length: 24 }, (_, i) => sailing(RAZ)(T0 + i * H));
    const v = judgeDepartures(evals, LIMITS);
    for (const r of v.results) if (r.ok) expect(r.breaches.includes('gate'), new Date(r.departureMs).toISOString()).toBe(r.gates!.some(gateMissed));
    expect(v.recommended).not.toBeNull();
    expect(v.recommended!.gates!.map((g) => g.state)).toEqual(['good']);
    expect(v.results.some((r) => r.ok && r.breaches.includes('gate'))).toBe(true);
  });
  it('nothing is said of a route without a pass', () => {
    const e = sailing(OPEN)(T0);
    expect(e.ok && e.gates).toEqual([]);
    expect(e.ok && judge(e, LIMITS).breaches).toEqual([]);
  });
});

describe('fittingDeparture', () => {
  it('the nearest departure that meets the pass at its hour, sailed and judged', async () => {
    const wrong = Array.from({ length: 48 }, (_, i) => T0 + 6 * H + i * 30 * MIN).find((t) => {
      const e = sailing(RAZ)(t);
      return e.ok && e.gates![0].state === 'against';
    })!;
    const f = await fittingDeparture(sailing(RAZ), wrong, LIMITS, { notBeforeMs: T0, ...now });
    expect(f!.gates!.every((g) => g.state === 'good')).toBe(true);
    expect(f!.breaches).toEqual([]);
    expect(f!.departureMs % (5 * MIN)).toBe(0);
    // Nothing nearer does as well
    for (let d = 5 * MIN; d < Math.abs(f!.departureMs - wrong); d += 5 * MIN)
      for (const t of [wrong - d, wrong + d]) {
        const e = sailing(RAZ)(t);
        if (t >= T0 && e.ok) expect(judge(e, LIMITS).breaches.length > 0 || e.gates!.some((g) => g.state !== 'good')).toBe(true);
      }
  });
  it('never before the time given', async () => {
    const f = await fittingDeparture(sailing(RAZ), T0 + 12 * H, LIMITS, { notBeforeMs: T0 + 12 * H, ...now });
    expect(f!.departureMs).toBeGreaterThanOrEqual(T0 + 12 * H);
  });
  it('when the weather is over the limits all day, the pass alone is met and the breach told', async () => {
    const f = await fittingDeparture(sailing(RAZ, () => ({ twsKn: 24, twd: 0 })), T0 + 6 * H, LIMITS, { notBeforeMs: T0, ...now });
    expect(f!.gates!.every((g) => g.state === 'good')).toBe(true);
    expect(f!.breaches).toContain('wind');
  });
});

describe('latestDeparture', () => {
  const hours = haversine(OPEN[0], OPEN[1]) / KM_PER_NM / 6;
  it('leaves as late as it can and still arrives in time, margin counted', async () => {
    const by = T0 + 20 * H;
    const r = await latestDeparture(sailing(OPEN), { byMs: by, notBeforeMs: T0, marginPct: 10, limits: LIMITS }, now);
    expect(r!.found).not.toBeNull();
    const { departureMs, etaMs } = r!.found!;
    expect(etaMs).toBeLessThan(by);
    expect(departureMs + hours * 1.1 * H).toBeLessThanOrEqual(by);
    expect(departureMs + 5 * MIN + hours * 1.1 * H).toBeGreaterThan(by);
  });
  it('through a pass, waits for the right hour', async () => {
    for (let k = 0; k < 6; k++) {
      const by = T0 + (24 + 2 * k) * H;
      const r = await latestDeparture(sailing(RAZ), { byMs: by, notBeforeMs: T0, marginPct: 10, limits: LIMITS }, now);
      expect(r!.found!.gates!.every((g) => g.state === 'good')).toBe(true);
      expect(r!.found!.etaMs).toBeLessThanOrEqual(by);
    }
  });
  it('none within the limits: says what stands in the way', async () => {
    const r = await latestDeparture(sailing(OPEN, () => ({ twsKn: 24, twd: 0 })), { byMs: T0 + 20 * H, notBeforeMs: T0, marginPct: 10, limits: LIMITS }, now);
    expect(r).toMatchObject({ found: null, inTime: expect.any(Number) });
    expect(r!.inTime).toBeGreaterThan(0);
    expect(r!.breaches[0]).toBe('wind');
  });
  it('too short a time: none arrives, and the soonest arrival is given', async () => {
    const r = await latestDeparture(sailing(OPEN), { byMs: T0 + 1 * H, notBeforeMs: T0, marginPct: 10, limits: LIMITS }, now);
    expect(r).toMatchObject({ found: null, inTime: 0 });
    expect(r!.soonestMs! - T0).toBeCloseTo(hours * 1.1 * H, -5);
  });
  it('stops when cancelled', async () => {
    expect(await latestDeparture(sailing(OPEN), { byMs: T0 + 20 * H, notBeforeMs: T0, marginPct: 10, limits: LIMITS }, { ...now, isCancelled: () => true })).toBeNull();
  });
});
