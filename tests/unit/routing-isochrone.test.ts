import { describe, expect, it } from 'vitest';
import { bearing, destination, haversine, KM_PER_NM } from '../../src/tools/geo';
import { BUILTIN_POLARS, type Polar } from '../../src/tools/polars';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { timeStepRoute } from '../../src/tools/routing/timestep';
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
