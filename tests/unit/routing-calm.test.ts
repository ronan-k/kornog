import { describe, expect, it } from 'vitest';
import { KN_PER_MS } from '../../src/data/units';
import { DEFAULT_WINDOW_LIMITS } from '../../src/panels/window';
import { calmText, departureLead, limitsText } from '../../src/tools/departure-view';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import { departureLimits, evaluateDeparture, evaluatePlan, judge, judgeDepartures, type DepartureOk, type SweepInput } from '../../src/tools/routing/departures';
import type { PlanLeg } from '../../src/tools/routing/plan';
import type { WindFn } from '../../src/tools/routing/wind';
import { DEFAULT_UNITS } from '../../src/data/units';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 26, 9, 0);
const START = { lat: 47.7, lon: -3.4 };
const END = destination(START, 0, 12 * KM_PER_NM);
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [2, 20], speeds: [[4, 4], [4, 4]] };
const input = (wind: WindFn): SweepInput => ({ points: [START, END], polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind });
const LIMITS = departureLimits(DEFAULT_WINDOW_LIMITS);
const sail = (wind: WindFn) => judge(evaluateDeparture(input(wind), T0, () => 9, [0, 22], () => 0.6) as DepartureOk, LIMITS);
const plain = (s: string | null) => (s ?? '').replace(/\s/g, ' ');

describe('a route on a day too calm for the weather window', () => {
  it('carries the smallest wind of the window limits', () => {
    expect(LIMITS.windMinKn! * 1).toBeCloseTo(DEFAULT_WINDOW_LIMITS.windMin * KN_PER_MS, 6);
    expect(plain(limitsText(LIMITS, DEFAULT_UNITS))).toMatch(/^vent moyen 8 à 20 nd, rafales 25 nd/);
  });

  it('is within the limits and said to be too calm when most of the passage is', () => {
    const r = sail(() => ({ twsKn: 5, twd: 90 }));
    expect(r.breaches).toEqual([]);
    expect(r.calm).toBe(true);
    expect(plain(calmText(r, LIMITS, DEFAULT_UNITS))).toBe('Possible, mais trop calme : moins de 8 nd sur la plus grande partie du trajet, moteur probable.');
  });

  it('is not when the wind is there most of the way', () => {
    const r = sail((_p, t) => ({ twsKn: t < T0 + H ? 5 : 12, twd: 90 }));
    expect(r.calm).toBe(false);
    expect(calmText(r, LIMITS, DEFAULT_UNITS)).toBeNull();
  });

  it('reads the optimised route the same way', () => {
    const leg = { index: 0, from: START, to: END, distKm: 22, cumKm: 22, startMs: T0, endMs: T0 + 3 * H, durationH: 3, twsKn: 5, maxTwsKn: 6, gustKn: 9, mode: 'direct', motorH: 0 } as unknown as PlanLeg;
    expect(judge(evaluatePlan([leg], () => ({ twsKn: 5, twd: 90 }), () => 0.5), LIMITS).calm).toBe(true);
  });

  it('advises a windier departure before a calm one, and never « conseillé » for a calm one alone', () => {
    const calm = evaluateDeparture(input(() => ({ twsKn: 5, twd: 90 })), T0, () => 9, [0, 22], () => 0.6) as DepartureOk;
    const windy = { ...calm, departureMs: T0 + 5 * H, etaMs: calm.etaMs + 6 * H, durationH: calm.durationH + 1, windsKn: [12, 12] };
    expect(judgeDepartures([calm, windy], LIMITS).recommended!.departureMs).toBe(T0 + 5 * H);
    const lead = plain(departureLead(judgeDepartures([calm], LIMITS), LIMITS));
    expect(lead).toMatch(/^Départ possible/);
    expect(lead).toContain('Trop calme : moins de 8 nd sur la plus grande partie du trajet');
  });
});
