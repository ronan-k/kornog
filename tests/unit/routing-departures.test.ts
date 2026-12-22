import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import {
  beyondLimit,
  DEFAULT_MAX_WIND_KN,
  departureCandidates,
  evaluateDeparture,
  loadMaxWind,
  saveMaxWind,
  scoreDepartures,
  sweepDepartures,
  type DepartureEval,
  type SweepInput
} from '../../src/tools/routing/departures';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 6, 20);
const START = { lat: 47.7, lon: -3.4 };
const END = destination(START, 0, 12 * KM_PER_NM);
/** 6 knots at every angle from 45° on, at every wind speed. */
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const noGust = () => null;
const input = (wind: WindFn): SweepInput => ({ points: [START, END], polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind });
const constant = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });

describe('departureCandidates', () => {
  it('lists 120 whole hours from the next whole hour', () => {
    const c = departureCandidates(NOW);
    expect(c).toHaveLength(120);
    expect(c[0]).toBe(Date.UTC(2026, 11, 22, 7, 0));
    expect(c[1] - c[0]).toBe(H);
    expect(c[119]).toBe(Date.UTC(2026, 11, 27, 6, 0));
  });
  it('starts at now when now is a whole hour', () => {
    expect(departureCandidates(Date.UTC(2026, 11, 22, 7, 0))[0]).toBe(Date.UTC(2026, 11, 22, 7, 0));
  });
});

describe('evaluateDeparture', () => {
  it('on a beam reach: no beating, strongest wind read along the track, gusts from the samples', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, (km) => 15 + km / 100, [0, 10, 22]);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.durationH).toBeCloseTo(2, 2);
    expect(e.beatingShare).toBe(0);
    expect(e.maxWindKn).toBeCloseTo(12, 6);
    expect(e.maxGustKn).toBeCloseTo(15.22, 6);
    expect(e.motorH).toBe(0);
  });
  it('head to wind: the whole passage is beating', () => {
    const e = evaluateDeparture(input(constant(12, 0)), NOW, noGust, [0]);
    expect(e.ok && e.beatingShare).toBeCloseTo(1, 6);
  });
  it('a single leg that beats only half-way has a share strictly between 0 and 1', () => {
    // wind from ahead for the first hour, then abeam
    const veer: WindFn = (_p, t) => ({ twsKn: 12, twd: t < NOW + H ? 0 : 90 });
    const e = evaluateDeparture(input(veer), NOW, noGust, [0]);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    expect(e.beatingShare).toBeGreaterThan(0.2);
    expect(e.beatingShare).toBeLessThan(0.8);
  });
  it('a missing wind value makes the departure not calculable, with the engine’s reason', () => {
    const gap: WindFn = (_p, t) => (t > NOW + H ? null : { twsKn: 12, twd: 90 });
    const e = evaluateDeparture(input(gap), NOW, noGust, [0]);
    expect(e.ok).toBe(false);
    if (!e.ok) expect(e.reason).toMatch(/Pas de données de vent/);
  });
  it('unknown gusts stay unknown, never zero', () => {
    const e = evaluateDeparture(input(constant(12, 90)), NOW, noGust, [0, 10]);
    expect(e.ok && e.maxGustKn).toBeNull();
  });
});

describe('scoreDepartures', () => {
  const ok = (departureMs: number, durationH: number, beatingShare: number, maxWindKn = 12, maxGustKn: number | null = 16): DepartureEval => ({ ok: true, departureMs, etaMs: departureMs + durationH * H, durationH, maxWindKn, maxGustKn, beatingShare, motorH: 0 });

  it('scores speed against the fastest and time not spent beating', () => {
    const { results, recommended } = scoreDepartures([ok(0, 4, 0), ok(H, 8, 0), ok(2 * H, 4, 1)], 25);
    expect(results.map((r) => (r.ok ? r.score : null))).toEqual([100, 68, 65]);
    expect(recommended?.departureMs).toBe(0);
  });
  it('keeps the earliest departure on a tie', () => {
    expect(scoreDepartures([ok(0, 4, 0), ok(H, 4, 0)], 25).recommended?.departureMs).toBe(0);
  });
  it('never recommends a departure beyond the limit, and says none when all are', () => {
    const s = scoreDepartures([ok(0, 3, 0, 30), ok(H, 6, 0, 12)], 25);
    expect(s.results[0].ok && s.results[0].overLimit).toBe(true);
    expect(s.recommended?.departureMs).toBe(H);
    expect(scoreDepartures([ok(0, 3, 0, 30)], 25).recommended).toBeNull();
  });
  it('flags gusts more than 35 % above the accepted wind', () => {
    expect(beyondLimit({ maxWindKn: 20, maxGustKn: 34 }, 25)).toBe(true);
    expect(beyondLimit({ maxWindKn: 20, maxGustKn: 33 }, 25)).toBe(false);
    expect(beyondLimit({ maxWindKn: 20, maxGustKn: null }, 25)).toBe(false);
  });
  it('leaves non-calculable departures unscored and out of the fastest reference', () => {
    const s = scoreDepartures([{ ok: false, departureMs: 0, reason: 'x' }, ok(H, 5, 0)], 25);
    expect(s.results[0].ok).toBe(false);
    expect(s.results[1].ok && s.results[1].score).toBe(100);
    expect(scoreDepartures([{ ok: false, departureMs: 0, reason: 'x' }], 25).recommended).toBeNull();
  });
});

describe('sweepDepartures', () => {
  const now = async () => undefined;
  it('recommends a departure after a calm morning', async () => {
    // calm (2 kn) for 24 h, then a fair 12 kn beam wind
    const wind: WindFn = (_p, t) => ({ twsKn: t < NOW + 24 * H ? 2 : 12, twd: 90 });
    const cands = departureCandidates(NOW);
    const evals = await sweepDepartures({ ...input(wind), maxMs: 6 * 24 * H }, cands, noGust, [0], { yieldFn: now });
    expect(evals).toHaveLength(120);
    const { recommended } = scoreDepartures(evals!, 25);
    expect(recommended!.departureMs).toBeGreaterThanOrEqual(NOW + 24 * H);
  });
  it('reports progress and stops when cancelled', async () => {
    const seen: number[] = [];
    let cancel = false;
    const res = await sweepDepartures(input(constant(12, 90)), departureCandidates(NOW), noGust, [0], {
      batch: 10,
      yieldFn: now,
      onProgress: (d) => {
        seen.push(d);
        cancel = true;
      },
      isCancelled: () => cancel
    });
    expect(res).toBeNull();
    expect(seen).toEqual([10]);
  });
});

describe('accepted wind storage', () => {
  it('defaults to 25 kn, keeps a value, clamps it and survives garbage', () => {
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(loadMaxWind(st)).toBe(DEFAULT_MAX_WIND_KN);
    saveMaxWind(18, st);
    expect(loadMaxWind(st)).toBe(18);
    saveMaxWind(99, st);
    expect(loadMaxWind(st)).toBe(60);
    m.set('kornog.departures.v1', '{not json');
    expect(loadMaxWind(st)).toBe(DEFAULT_MAX_WIND_KN);
  });
});
