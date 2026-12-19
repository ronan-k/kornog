import { describe, expect, it } from 'vitest';
import { destination, haversine, KM_PER_NM } from '../../src/tools/geo';
import type { Polar } from '../../src/tools/polars';
import { timeAtDistance, timeStepRoute } from '../../src/tools/routing/timestep';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8, 0);
const START = { lat: 47.7, lon: -3.4 };

/** 6 knots at every angle from 45° on, at every wind speed of the table: easy sums. */
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
/** Boat speed is TWS / 3 at any angle from 45° on: a wind that changes with time changes the speed. */
const PROP: Polar = { id: 'prop', label: 'prop', twa: [45, 180], tws: [5, 10, 20, 40], speeds: [[5 / 3, 10 / 3, 20 / 3, 40 / 3], [5 / 3, 10 / 3, 20 / 3, 40 / 3]] };

const constantWind = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });
const northBy = (nm: number) => destination(START, 0, nm * KM_PER_NM);

describe('timeStepRoute', () => {
  it('sails 10 NM on a beam reach at 85 % of 6 knots in exactly the distance over speed', () => {
    const r = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 0.85, wind: constantWind(10, 90) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const km = haversine(START, northBy(10));
    expect(r.totalKm).toBeCloseTo(km, 6);
    expect((r.etaMs - DEP) / H).toBeCloseTo(10 / (6 * 0.85), 3);
    const leg = r.legs[0];
    expect(leg.twsKn).toBeCloseTo(10, 6);
    expect(leg.twa).toBeGreaterThan(89);
    expect(leg.twa).toBeLessThan(91);
    expect(leg.pointOfSail).toBe('travers');
    expect(leg.mode).toBe('direct');
    expect(leg.boatKn).toBeCloseTo(5.1, 6);
  });

  it('beats head to wind with the best VMG and flags the leg as tacking', () => {
    const r = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: constantWind(10, 0) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // best angle is the table's 45°: VMG = 6 cos 45°
    expect((r.etaMs - DEP) / H).toBeCloseTo(10 / (6 * Math.cos(Math.PI / 4)), 2);
    expect(r.legs[0].mode).toBe('tack');
    expect(r.legs[0].pointOfSail).toBe('debout');
  });

  it('gybes dead downwind and says so', () => {
    const r = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: constantWind(10, 180) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.legs[0].mode).toBe('direct'); // flat polar: running straight is as fast as gybing
    const deep: Polar = { id: 'deep', label: 'deep', twa: [45, 135, 180], tws: [5, 20], speeds: [[4, 4], [6, 6], [2, 2]] };
    const g = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: deep, efficiency: 1, wind: constantWind(10, 180) });
    expect(g.ok).toBe(true);
    if (g.ok) expect(g.legs[0].mode).toBe('gybe');
  });

  it('follows a wind that changes with time: 10 kn of wind (3.33 kn of boat speed) for an hour, then 20 kn (6.67 kn)', () => {
    const wind: WindFn = (_p, t) => ({ twsKn: t < DEP + H ? 10 : 20, twd: 90 });
    const r = timeStepRoute({ points: [START, northBy(8)], departureMs: DEP, polar: PROP, efficiency: 1, wind });
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.etaMs - DEP) / H).toBeCloseTo(1 + (8 - 10 / 3) / (20 / 3), 3);
  });

  it('adds the legs of a route with a corner, one row per leg', () => {
    const b = northBy(6);
    const c = destination(b, 90, 4 * KM_PER_NM);
    const r = timeStepRoute({ points: [START, b, c], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: constantWind(10, 270) });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.legs).toHaveLength(2);
    expect(r.legs[0].durationH).toBeCloseTo(1, 2);
    expect(r.legs[1].durationH).toBeCloseTo(4 / 6, 2);
    expect(r.legs[1].startMs).toBe(r.legs[0].endMs);
    expect(r.legs[1].mode).toBe('direct');
  });

  it('stops and says so when the wind is missing at a step, never assuming a calm', () => {
    const wind: WindFn = (_p, t) => (t < DEP + 30 * 60_000 ? { twsKn: 10, twd: 90 } : null);
    const r = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, wind });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('no-wind');
    expect(r.error.message).toMatch(/pas de données de vent/i);
    expect(r.error.distKm).toBeGreaterThan(0);
  });

  it('stops in a real calm instead of dividing by zero', () => {
    const r = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: constantWind(0, 90) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('calm');
  });

  it('gives up past the time horizon', () => {
    const r = timeStepRoute({ points: [START, northBy(500)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: constantWind(10, 90), maxMs: 24 * H });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('horizon');
  });
});

describe('timeAtDistance', () => {
  it('interpolates the arrival time along the recorded track', () => {
    const track = [{ distKm: 0, tMs: 0 }, { distKm: 10, tMs: 1000 }, { distKm: 30, tMs: 2000 }];
    expect(timeAtDistance(track, 5)).toBe(500);
    expect(timeAtDistance(track, 20)).toBe(1500);
    expect(timeAtDistance(track, 99)).toBe(2000);
    expect(timeAtDistance(track, -1)).toBe(0);
  });
});

describe('timeStepRoute default manoeuvre penalties', () => {
  it('charges a minute per tack of a beat by default', () => {
    const free = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 0 }, wind: constantWind(10, 0) });
    const dflt = timeStepRoute({ points: [START, northBy(10)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: constantWind(10, 0) });
    if (!free.ok || !dflt.ok) throw new Error('should be ok');
    expect(dflt.etaMs - free.etaMs).toBe(dflt.legs[0].maneuvers.tacks * 60_000);
  });
});
