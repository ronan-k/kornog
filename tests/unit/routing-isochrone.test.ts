import { describe, expect, it } from 'vitest';
import { bearing, destination, haversine, KM_PER_NM } from '../../src/tools/geo';
import { BUILTIN_POLARS, DEFAULT_SAIL, directSpeed, type Polar } from '../../src/tools/polars';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import type { CurrentFn } from '../../src/tools/routing/current';
import { legsFromIsochrone } from '../../src/tools/routing/plan';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8, 0);
const START = { lat: 47.7, lon: -3.4 };
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const uniform = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });

/** Distance of `p` from the great circle through a and b, km (small distances). */
function crossTrack(a: { lat: number; lon: number }, b: { lat: number; lon: number }, p: { lat: number; lon: number }): number {
  const d13 = haversine(a, p) / 6371.0088;
  const t13 = (bearing(a, p) * Math.PI) / 180;
  const t12 = (bearing(a, b) * Math.PI) / 180;
  return Math.abs(Math.asin(Math.sin(d13) * Math.sin(t13 - t12)) * 6371.0088);
}

describe('isochroneRoute', () => {
  it('on a uniform wind with a downwind target, follows the straight line at the polar speed', () => {
    const end = destination(START, 180, 20 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(12, 0) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.etaMs - DEP) / H).toBeCloseTo(20 / 6, 2);
    expect(Math.max(...r.path.map((p) => crossTrack(START, end, p)))).toBeLessThan(0.1);
    expect(r.tacks + r.gybes).toBe(0);
    expect(r.path[0]).toMatchObject({ lat: START.lat, lon: START.lon, tMs: DEP });
    expect(r.path[r.path.length - 1]).toMatchObject({ lat: end.lat, lon: end.lon, tMs: r.etaMs });
    expect(r.isochrones.length).toBeGreaterThanOrEqual(3);
  });

  it('on a uniform wind with an upwind target, tacks, and never beats the VMG bound', () => {
    const end = destination(START, 0, 20 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(12, 0) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const bound = 20 / (6 * Math.cos(Math.PI / 4)); // hours at the best VMG, straight to windward
    const hours = (r.etaMs - DEP) / H;
    expect(hours).toBeGreaterThanOrEqual(bound - 1e-6);
    expect(hours).toBeLessThan(bound * 1.1);
    expect(r.tacks).toBeGreaterThanOrEqual(1);
    // every segment respects the no-go zone
    for (const p of r.path.slice(1)) expect(p.twa).toBeGreaterThanOrEqual(45 - 1e-6);
    // and the distance sailed is longer than the straight line
    expect(r.distKm).toBeGreaterThan(haversine(START, end));
  });

  it('does not zig-zag for nothing on a long beat: a tack costs time', () => {
    const end = destination(START, 0, 150 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, 0) });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.tacks).toBeGreaterThanOrEqual(1);
      expect(r.tacks).toBeLessThanOrEqual(15);
    }
  });

  it('is no slower than sailing the straight line with the same polar and wind', () => {
    const polar = BUILTIN_POLARS[1];
    const wind = uniform(10, 160);
    const end = destination(START, 0, 30 * KM_PER_NM);
    const iso = isochroneRoute({ start: START, end, departureMs: DEP, polar, efficiency: 0.85, wind });
    const direct = timeStepRoute({ points: [START, end], departureMs: DEP, polar, efficiency: 0.85, wind });
    expect(iso.ok && direct.ok).toBe(true);
    if (iso.ok && direct.ok) expect(iso.etaMs).toBeLessThanOrEqual(direct.etaMs + 0.02 * (direct.etaMs - DEP));
  });

  it('uses a wind shift: header on the first leg, lift later, beats the straight line', () => {
    const polar = BUILTIN_POLARS[1];
    // The wind blows from the north in the west, from the east in the east: going round pays
    const wind: WindFn = (p) => (p.lon < START.lon + 0.05 ? { twsKn: 12, twd: 340 } : { twsKn: 12, twd: 60 });
    const end = destination(START, 90, 25 * KM_PER_NM);
    const iso = isochroneRoute({ start: START, end, departureMs: DEP, polar, efficiency: 0.85, wind });
    const direct = timeStepRoute({ points: [START, end], departureMs: DEP, polar, efficiency: 0.85, wind });
    expect(iso.ok && direct.ok).toBe(true);
    if (iso.ok && direct.ok) expect(iso.etaMs).toBeLessThanOrEqual(direct.etaMs + 1);
  });

  it('stops with a clear message when the wind is missing, never assuming a calm', () => {
    const end = destination(START, 90, 20 * KM_PER_NM);
    const wind: WindFn = (_p, t) => (t <= DEP + H ? { twsKn: 10, twd: 270 } : null);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('no-wind');
      expect(r.error.message).toMatch(/pas de données de vent/i);
    }
  });

  it('can be cancelled between steps', () => {
    const end = destination(START, 90, 100 * KM_PER_NM);
    let calls = 0;
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(10, 270), isCancelled: () => ++calls > 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('cancelled');
  });

  it('reports its progress at every step', () => {
    const end = destination(START, 90, 30 * KM_PER_NM);
    const seen: number[] = [];
    isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(10, 270), onProgress: (p) => seen.push(p.step) });
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('honours a 30 minute step', () => {
    const end = destination(START, 180, 20 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(12, 0), stepMs: 30 * 60_000 });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect((r.etaMs - DEP) / H).toBeCloseTo(20 / 6, 2);
      expect(r.isochrones.length).toBeGreaterThanOrEqual(6);
    }
  });

  it('gives up past its horizon', () => {
    const end = destination(START, 90, 400 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: uniform(10, 270), maxMs: 12 * H });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('horizon');
  });
});

describe('the time of arrival when wind or stream change on the way', () => {
  const polar = BUILTIN_POLARS[1];
  const MIN = 60_000;
  const north = (nm: number) => destination(START, 0, nm * KM_PER_NM);
  /** From 15 knots down to `to`, starting `at` hours after departure, 12 knots less an hour later. */
  const falling = (at: number, to = 3): WindFn => (_p, t) => ({ twsKn: Math.max(to, 15 - 12 * Math.max(0, (t - DEP) / H - at)), twd: 90 });
  /** The route, and the minutes by which sailing its own track minute by minute arrives later. */
  const late = (nm: number, stepH: number, wind: WindFn, current?: CurrentFn) => {
    const r = isochroneRoute({ start: START, end: north(nm), departureMs: DEP, polar, efficiency: 0.85, wind, current, stepMs: stepH * H });
    if (!r.ok) throw new Error(r.error.message);
    const again = timeStepRoute({ points: r.path, departureMs: DEP, polar, efficiency: 0.85, wind, current, stepMs: MIN });
    if (!again.ok) throw new Error(again.error.message);
    return { r, min: (again.etaMs - r.etaMs) / MIN };
  };

  it('counts the wind that falls within the last step', () => {
    expect(Math.abs(late(5, 1, falling(0, 2)).min)).toBeLessThan(1);
  });
  it('counts the stream that turns within the last step', () => {
    const turning: CurrentFn = (_p, t) => {
      const kn = 3 - 6 * Math.min(1, (t - DEP) / H);
      return { kn: Math.abs(kn), to: kn >= 0 ? 0 : 180 };
    };
    expect(Math.abs(late(5, 1, uniform(12, 90), turning).min)).toBeLessThan(1);
  });
  it('sails on along the line when the arrival slips past the step', () => {
    const { r } = late(6.5, 1, falling(0, 2));
    const straight = timeStepRoute({ points: [START, north(6.5)], departureMs: DEP, polar, efficiency: 0.85, wind: falling(0, 2), stepMs: MIN });
    if (!straight.ok) throw new Error(straight.error.message);
    expect(straight.etaMs - DEP).toBeGreaterThan(H);
    expect(r.etaMs).toBeLessThanOrEqual(straight.etaMs + 2 * MIN);
  });
  it('arrives within the step when the wind comes up', () => {
    const rising: WindFn = (_p, t) => ({ twsKn: Math.min(15, 2 + 26 * ((t - DEP) / H)), twd: 90 });
    const { r, min } = late(4, 1, rising);
    expect(r.etaMs - DEP).toBeLessThan(H);
    expect(Math.abs(min)).toBeLessThan(1);
  });
  // A wind that starts falling between two readings of a long step is still caught late, by minutes
  for (const [nm, stepH, falls, within] of [[40, 0.5, [1.25, 1.75, 4.5], 1], [100, 1, [1.25, 14.25], 1], [250, 1, [1.25], 1], [250, 2, [1.25, 37.25], 6]] as const)
    it(`agrees with its own track re-sailed: ${nm} NM by steps of ${stepH} h`, () => {
      for (const at of falls) expect(Math.abs(late(nm, stepH, falling(at)).min)).toBeLessThan(within);
    });
});

describe('the time lost in manoeuvres', () => {
  const beat = (nm: number, loss: number) => {
    const r = isochroneRoute({ start: START, end: destination(START, 0, nm * KM_PER_NM), departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, settings: { tackLossS: loss, gybeLossS: loss }, wind: uniform(12, 0) });
    if (!r.ok) throw new Error(r.error.message);
    return r;
  };
  it('the tack between the two last boards is in the time of arrival', () => {
    const free = beat(2, 0);
    for (const loss of [60, 120]) {
      const r = beat(2, loss);
      expect(r.tacks).toBe(1);
      expect((r.etaMs - free.etaMs) / 1000).toBeCloseTo(loss, 0);
      expect(legsFromIsochrone(r.path, { ...DEFAULT_SAIL, tackLossS: loss }).reduce((s, l) => s + l.lostS, 0)).toBe(loss);
    }
  });
  it('a whole beat is as long as its boards at the speed of the polar, and the time it says it lost', () => {
    const r = beat(20, 120);
    const sailedH = r.path.slice(1).reduce((s, p, i) => s + haversine(r.path[i], p) / KM_PER_NM / p.boatKn!, 0);
    expect(r.tacks).toBeGreaterThan(0);
    // The speed told on a leg with a tack is the one of the boat under way
    expect(((r.etaMs - DEP) / H - sailedH) * 3600).toBeCloseTo(r.lostS, -1);
  });
  it('a manoeuvre longer than the first sub-step still costs all its time', () => {
    // A wind that comes up fast is read every seven minutes and a half here; a tack takes ten
    const wind: WindFn = (_p, t) => ({ twsKn: 5 + 6 * ((t - DEP) / H), twd: 0 });
    const settings = { tackLossS: 600, gybeLossS: 600 };
    const r = isochroneRoute({ start: START, end: destination(START, 0, 12 * KM_PER_NM), departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, settings, wind, stepMs: H / 4 });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.tacks).toBeGreaterThan(1);
    // Each leg sailed again by steps of ten seconds, once its manoeuvre is over
    r.path.slice(1).forEach((leg, i) => {
      const from = r.path[i];
      let t = from.tMs + (leg.maneuver ? 600_000 : 0);
      for (let nm = haversine(from, leg) / KM_PER_NM; nm > 0; t += 10_000) nm -= directSpeed(BUILTIN_POLARS[1], leg.twa!, wind(from, t)!.twsKn, { ...DEFAULT_SAIL, ...settings }).kn / 360;
      expect(Math.abs(t - leg.tMs) / 60_000).toBeLessThan(0.5);
    });
  });
});
