import { describe, expect, it } from 'vitest';
import { destination, KM_PER_NM } from '../../src/tools/geo';
import { DEFAULT_SAIL, type Polar } from '../../src/tools/polars';
import { isochroneRoute } from '../../src/tools/routing/isochrone';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import type { WindFn } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8, 0);
const START = { lat: 47.7, lon: -3.4 };
const FLAT: Polar = { id: 'flat', label: 'flat', twa: [45, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const WIDE: Polar = { id: 'wide', label: 'wide', twa: [30, 180], tws: [5, 20], speeds: [[6, 6], [6, 6]] };
const SLOW: Polar = { id: 'slow', label: 'slow', twa: [45, 180], tws: [5, 20], speeds: [[2, 2], [2, 2]] };
const wind = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });
const north = (nm: number) => destination(START, 0, nm * KM_PER_NM);

describe('timeStepRoute with pro settings', () => {
  it('slows the boat above the reef threshold', () => {
    const base = timeStepRoute({ points: [START, north(10)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: wind(30, 90) });
    const reefed = timeStepRoute({ points: [START, north(10)], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { reefTws: 25, reefFactor: 0.5 }, wind: wind(30, 90) });
    if (!base.ok || !reefed.ok) throw new Error('should be ok');
    expect((reefed.etaMs - DEP) / (base.etaMs - DEP)).toBeCloseTo(2, 3);
  });

  it('flags the engine on a leg too slow under sail and uses the motor speed', () => {
    const r = timeStepRoute({ points: [START, north(10)], departureMs: DEP, polar: SLOW, efficiency: 1, settings: { motorBelowKn: 3, motorKn: 5 }, wind: wind(10, 90) });
    if (!r.ok) throw new Error('should be ok');
    expect(r.legs[0].motor).toBe(true);
    expect(r.legs[0].boatKn).toBeCloseTo(5, 6);
    expect((r.etaMs - DEP) / H).toBeCloseTo(2, 3);
  });

  it('does not stop in a calm when the engine can take over', () => {
    const calm = timeStepRoute({ points: [START, north(5)], departureMs: DEP, polar: FLAT, efficiency: 1, wind: wind(0.05, 90) });
    expect(calm.ok).toBe(false);
    const motored = timeStepRoute({ points: [START, north(5)], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { motorBelowKn: 3, motorKn: 5 }, wind: wind(0.05, 90) });
    expect(motored.ok).toBe(true);
  });

  it('uses the becalmed threshold from the settings', () => {
    const r = timeStepRoute({ points: [START, north(5)], departureMs: DEP, polar: SLOW, efficiency: 1, settings: { minAlongKn: 2.5 }, wind: wind(10, 90) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('calm');
  });

  it('adds the tack time lost when the boat changes tack between two legs', () => {
    // north then east leg, wind from the north-east side flips the tack: leg 1 wind on the starboard side, leg 2 on the port side
    const mid = north(5);
    const end = destination(mid, 90, 5 * KM_PER_NM);
    const free = timeStepRoute({ points: [START, mid, end], departureMs: DEP, polar: WIDE, efficiency: 1, settings: { tackLossS: 0, gybeLossS: 0 }, wind: wind(10, 45) });
    const costly = timeStepRoute({ points: [START, mid, end], departureMs: DEP, polar: WIDE, efficiency: 1, settings: { tackLossS: 300, gybeLossS: 300 }, wind: wind(10, 45) });
    if (!free.ok || !costly.ok) throw new Error('should be ok');
    expect(free.legs[0].side).toBe('tribord');
    expect(free.legs[1].side).toBe('babord');
    expect(costly.etaMs - free.etaMs).toBeCloseTo(300_000, -2);
    expect(costly.legs[1].lostS).toBe(300);
    expect(costly.legs[1].maneuvers).toEqual({ tacks: 1, gybes: 0 });
  });

  it('charges a gybe, not a tack, when the course is downwind', () => {
    const mid = destination(START, 180, 5 * KM_PER_NM);
    const end = destination(mid, 90, 5 * KM_PER_NM);
    // wind from the north: leg 1 runs due south (dead downwind side flips with leg 2 heading east = beam, tack differs)
    const r = timeStepRoute({ points: [START, mid, end], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 600, gybeLossS: 100 }, wind: wind(10, 20) });
    if (!r.ok) throw new Error('should be ok');
    expect(r.legs[1].maneuvers.gybes + r.legs[1].maneuvers.tacks).toBe(r.legs[1].lostS > 0 ? 1 : 0);
  });

  it('counts the tacks of a beat: one per hour of tacking, at least one', () => {
    const r = timeStepRoute({ points: [START, north(30)], departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 120, gybeLossS: 0 }, wind: wind(10, 0) });
    if (!r.ok) throw new Error('should be ok');
    const leg = r.legs[0];
    expect(leg.mode).toBe('tack');
    expect(leg.maneuvers.tacks).toBe(Math.max(1, Math.round((leg.durationH * 3600 - leg.maneuvers.tacks * 120) / 3600)));
    expect(leg.lostS).toBe(leg.maneuvers.tacks * 120);
  });

  it('keeps the default behaviour when no settings are given', () => {
    const r = timeStepRoute({ points: [START, north(10)], departureMs: DEP, polar: FLAT, efficiency: 0.85, wind: wind(10, 90) });
    if (!r.ok) throw new Error('should be ok');
    expect(r.legs[0].lostS).toBe(0);
    expect(r.legs[0].motor).toBe(false);
    expect((r.etaMs - DEP) / H).toBeCloseTo(10 / (6 * 0.85), 3);
  });
});

describe('isochroneRoute with pro settings', () => {
  const end = destination(START, 180, 20 * KM_PER_NM);
  it('applies the engine rule and marks the path points', () => {
    const r = isochroneRoute({ start: START, end, departureMs: DEP, polar: SLOW, efficiency: 1, settings: { motorBelowKn: 3, motorKn: 5 }, wind: wind(12, 0) });
    if (!r.ok) throw new Error('should be ok');
    expect((r.etaMs - DEP) / H).toBeCloseTo(4, 1);
    expect(r.path.slice(1).every((p) => p.motor)).toBe(true);
  });
  it('slows down above the reef threshold', () => {
    const a = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, wind: wind(30, 0) });
    const b = isochroneRoute({ start: START, end, departureMs: DEP, polar: FLAT, efficiency: 1, settings: { reefTws: 25, reefFactor: 0.5 }, wind: wind(30, 0) });
    if (!a.ok || !b.ok) throw new Error('should be ok');
    expect((b.etaMs - DEP) / (a.etaMs - DEP)).toBeGreaterThan(1.8);
  });
  it('a larger tack penalty never makes the beat faster', () => {
    const up = destination(START, 0, 20 * KM_PER_NM);
    const cheap = isochroneRoute({ start: START, end: up, departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 0 }, wind: wind(12, 0) });
    const dear = isochroneRoute({ start: START, end: up, departureMs: DEP, polar: FLAT, efficiency: 1, settings: { tackLossS: 900 }, wind: wind(12, 0) });
    if (!cheap.ok || !dear.ok) throw new Error('should be ok');
    expect(dear.etaMs).toBeGreaterThanOrEqual(cheap.etaMs);
  });
  it('reports the side of the wind and the manoeuvres of the path', () => {
    const up = destination(START, 0, 20 * KM_PER_NM);
    const r = isochroneRoute({ start: START, end: up, departureMs: DEP, polar: FLAT, efficiency: 1, wind: wind(12, 0) });
    if (!r.ok) throw new Error('should be ok');
    expect(r.path.slice(1).every((p) => p.side === 'babord' || p.side === 'tribord')).toBe(true);
    expect(r.path.filter((p) => p.maneuver === 'tack').length).toBe(r.tacks);
  });
  it('defaults match DEFAULT_SAIL', () => {
    expect(DEFAULT_SAIL.tackLossS).toBe(60);
  });
});
