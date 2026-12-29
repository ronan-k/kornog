/**
 * Whole passages against an answer worked out another way. In a wind and a stream that are the same
 * everywhere, what a boat can reach in a time is the sum of the velocities she can have over the
 * ground, boards mixed as she likes: the shortest time to a place follows without any search. No
 * route may beat it, and a good one comes close.
 */
import { describe, expect, it } from 'vitest';
import { destination, haversine, KM_PER_NM, rad, type LatLon } from '../../src/tools/geo';
import { BUILTIN_POLARS, polarSpeed } from '../../src/tools/polars';
import type { CurrentAt } from '../../src/tools/routing/current';
import { isochroneRoute, type LandInput } from '../../src/tools/routing/isochrone';
import { cellIndex, createGrid, LAND, segmentClear, WATER } from '../../src/tools/routing/land-grid';
import { timeStepRoute } from '../../src/tools/routing/timestep';
import type { WindAt } from '../../src/tools/routing/wind';

const H = 3_600_000;
const DEP = Date.UTC(2026, 5, 19, 8);
const START = { lat: 47.7, lon: -3.4 };
const EFF = 0.85;
const boat = { departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: EFF };
const FREE_TURNS = { tackLossS: 0, gybeLossS: 0 };
type Blow = (p: LatLon, tMs: number) => WindAt;
type Flow = (p: LatLon, tMs: number) => CurrentAt;

const DEGREES = Array.from({ length: 360 }, (_, d) => d);
/** Wind angles, half a circle: the other half is the same. */
const ANGLES = DEGREES.filter((d) => d <= 180);
/** The most she can make good toward a bearing, knots, going where she likes. */
function best(toward: number, w: WindAt, c?: CurrentAt): number {
  const sailed = Math.max(...ANGLES.map((h) => polarSpeed(boat.polar, h, w.twsKn) * EFF * Math.max(...[-1, 1].map((s) => Math.cos(rad(w.twd + s * h - toward))))));
  return sailed + (c ? c.kn * Math.cos(rad(c.to - toward)) : 0);
}
/** Hours of the fastest passage there is, manoeuvres free. */
function shortest(course: number, nm: number, wind: Blow, current?: Flow, stepH = 0.1): number {
  const sides = DEGREES.filter((d) => d % 5 === 0);
  const reached = sides.map(() => 0);
  for (let t = 0; t < 100; t += stepH) {
    const at = DEP + (t + stepH / 2) * H;
    const [w, c] = [wind(START, at), current?.(START, at)];
    sides.forEach((s, i) => (reached[i] += best(s, w, c) * stepH));
    if (sides.every((s, i) => reached[i] >= nm * Math.cos(rad(course - s)))) return t + stepH;
  }
  return NaN;
}
/** Speed made good on one line over the ground, knots: the best mix of two headings whose drifts cancel. */
function alongLine(course: number, w: WindAt, c: CurrentAt): number {
  const v = DEGREES.map((h) => {
    const kn = polarSpeed(boat.polar, w.twd - h, w.twsKn) * EFF;
    return { along: kn * Math.cos(rad(h - course)) + c.kn * Math.cos(rad(c.to - course)), across: kn * Math.sin(rad(h - course)) + c.kn * Math.sin(rad(c.to - course)) };
  });
  let top = -Infinity;
  for (const a of v) if (a.across < 0) for (const b of v) if (b.across >= 0) top = Math.max(top, a.along + ((b.along - a.along) * -a.across) / (b.across - a.across));
  return top;
}

/** Open sea, or with an island across the way. */
function sea(island?: { south: number; north: number; west: number; east: number }): LandInput {
  const grid = createGrid({ south: 45.5, north: 50.2, west: -7.5, east: 0.5 }, 2 ** 14);
  grid.cells.fill(WATER);
  if (island) for (let lat = island.south; lat < island.north; lat += 0.005) for (let lon = island.west; lon < island.east; lon += 0.005) grid.cells[cellIndex(grid, { lat, lon })] = LAND;
  return { grid, passable: Uint8Array.from(grid.cells, (s) => (s === LAND ? 0 : 1)) };
}

describe('a line held across a stream', () => {
  // Course north, 12 knots of wind: where it comes from, where the stream goes to
  it.each([
    [45, 135],
    [310, 90],
    [310, 270],
    [0, 90],
    [180, 90],
    [200, 270],
    [50, 180],
    [90, 0]
  ])('wind from %i°, 2 knots of stream to %i°: the angle to the wind is that of the heading steered', (twd, to) => {
    const w = { twsKn: 12, twd };
    const c = { kn: 2, to };
    const input = { ...boat, wind: () => w, current: () => c, settings: FREE_TURNS };
    const end = destination(START, 0, 20 * KM_PER_NM);
    const hours = 20 / alongLine(0, w, c);
    const direct = timeStepRoute({ ...input, points: [START, end] });
    const fast = isochroneRoute({ ...input, start: START, end });
    if (!direct.ok || !fast.ok) throw new Error('no route');
    expect(Math.abs((direct.etaMs - DEP) / H / hours - 1)).toBeLessThan(0.015);
    expect(Math.abs((fast.etaMs - DEP) / H / hours - 1)).toBeLessThan(0.015);
  });

  it('says that a stream stronger than the boat across the line stops her', () => {
    const r = timeStepRoute({ ...boat, points: [START, destination(START, 0, 5 * KM_PER_NM)], wind: () => ({ twsKn: 5, twd: 90 }), current: () => ({ kn: 6, to: 90 }) });
    expect(!r.ok && r.error.kind).toBe('current');
  });
});

describe('the next leg is entered on the tack the last one ended on', () => {
  it('counts no manoeuvre when the wind has already crossed the bow on the way', () => {
    const mid = destination(START, 0, 12 * KM_PER_NM);
    const end = destination(mid, 0, 5 * KM_PER_NM);
    const wind: Blow = (_p, t) => ({ twsKn: 12, twd: t < DEP + H ? 90 : 270 });
    const r = timeStepRoute({ ...boat, points: [START, mid, end], wind });
    if (!r.ok) throw new Error('no route');
    expect(r.legs.map((l) => l.side)).toEqual(['tribord', 'babord']);
    expect(r.legs[1].maneuvers).toEqual({ tacks: 0, gybes: 0 });
  });
});

describe('the optimised route, against the shortest time there is', () => {
  const OPEN = sea();
  const turning: Blow = (_p, t) => ({ twsKn: 14, twd: 300 + (5 * (t - DEP)) / H });
  const front: Blow = (_p, t) => ({ twsKn: 16, twd: t - DEP < 8 * H ? 230 : 310 });
  const steady = (twd: number): Blow => () => ({ twsKn: 12, twd });
  const tide: Flow = (_p, t) => {
    const s = 2 * Math.sin((((t - DEP) / H) * Math.PI) / 6.2);
    return { kn: Math.abs(s), to: s > 0 ? 90 : 270 };
  };
  const passages: { name: string; course: number; nm: number; wind: Blow; current?: Flow; within: number }[] = [
    { name: 'a long beat', course: 0, nm: 100, wind: steady(0), within: 0.012 },
    { name: 'a long run', course: 180, nm: 100, wind: steady(0), within: 0.012 },
    { name: 'a wind that turns', course: 0, nm: 120, wind: turning, within: 0.015 },
    { name: 'a front on the way', course: 270, nm: 120, wind: front, within: 0.02 },
    { name: 'a beat across the tide', course: 0, nm: 40, wind: () => ({ twsKn: 10, twd: 10 }), current: tide, within: 0.02 }
  ];
  it.each(passages)('$name', ({ course, nm, wind, current, within }) => {
    const end = destination(START, course, nm * KM_PER_NM);
    const hours = shortest(course, nm, wind, current);
    const direct = timeStepRoute({ ...boat, points: [START, end], wind, current });
    if (!direct.ok) throw new Error('no direct route');
    // On the open sea the coastline changes nothing, and a shorter step must not find a slower route
    for (const [land, stepMin] of [[undefined, 60], [OPEN, 60], [OPEN, 30]] as const) {
      const r = isochroneRoute({ ...boat, start: START, end, wind, current, land, stepMs: stepMin * 60_000 });
      if (!r.ok) throw new Error(r.error.message);
      const took = (r.etaMs - DEP) / H;
      expect(took).toBeGreaterThan(hours * 0.99);
      expect(took).toBeLessThan(hours * (1 + within));
      expect(r.etaMs).toBeLessThanOrEqual(direct.etaMs);
    }
  }, 30_000);
});

describe('the route found can be sailed', () => {
  it('goes round an island in a strong stream, no leg faster than the boat and the stream allow', () => {
    const land = sea({ south: 47.95, north: 48.05, west: -3.7, east: -3.2 });
    const end = destination(START, 0, 40 * KM_PER_NM);
    const wind: Blow = (p) => ({ twsKn: 10 + 4 * (p.lat - START.lat), twd: 20 });
    const current: Flow = (p) => ({ kn: 2.5, to: p.lon < -3.4 ? 90 : 270 });
    const r = isochroneRoute({ ...boat, start: START, end, wind, current, land });
    if (!r.ok) throw new Error(r.error.message);
    r.path.slice(1).forEach((p, i) => {
      const a = r.path[i];
      const h = (p.tMs - a.tMs) / H;
      expect(segmentClear(land.grid, land.passable, a, p)).toBe(true);
      const nm = haversine(a, p) / KM_PER_NM;
      const most = Math.max(...[a, p].flatMap((q) => [90, 270].map((to) => alongCourse(a, p, wind(q, 0), { kn: 2.5, to }))));
      expect(nm).toBeLessThanOrEqual(most * h * 1.02 + 0.05);
    });
  });
});

/** The most she can make from a to b, stream included. */
function alongCourse(a: LatLon, b: LatLon, w: WindAt, c: CurrentAt): number {
  const course = (Math.atan2((b.lon - a.lon) * Math.cos(rad(a.lat)), b.lat - a.lat) * 180) / Math.PI;
  return best(course, w, c);
}
