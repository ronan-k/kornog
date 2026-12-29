import { describe, expect, it } from 'vitest';
import type { Mark, MarkKind } from '../../src/layers/marks/marks';
import { destination, haversine, pathLength, type LatLon } from '../../src/tools/geo';
import { routeHazards } from '../../src/tools/route-hazards';
import { cellIndex, cellKm, connected, createGrid, WATER } from '../../src/tools/routing/land-grid';
import { DANGER_M, keepOuts, keepTable, OFF_GROUND, warningMarks } from '../../src/tools/routing/keep-out';
import { followWater } from '../../src/tools/routing/water-path';
import { BOX, box, syntheticGrid } from './land-helpers';

const mark = (kind: MarkKind, p: LatLon, name = ''): Mark => ({ kind, lat: p.lat, lon: p.lon, name, info: '', floating: false });
const W = { lat: 47.2, lon: -3.9 };
const E = { lat: 47.2, lon: -3.5 };
const MID = { lat: 47.2, lon: -3.7 };
const sea = () => syntheticGrid(BOX, () => false);
const OPTS = { marginKm: 0.2, maxSnapKm: 3 };
const follow = (marks: Mark[], points: LatLon[] = [W, E], g = sea()) => {
  const r = followWater(g, points, { ...OPTS, zones: keepOuts(warningMarks(marks)) });
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe('the way round and charted dangers', () => {
  it('leaves a straight leg alone when no danger is near', () => {
    // Round a cape, where the way is searched: marks that warn about nothing change nothing
    const cape = () => syntheticGrid(BOX, (p) => p.lat > 47.1 && Math.abs(p.lon - MID.lon) < 0.02);
    const plain = followWater(cape(), [W, E], OPTS);
    const marked = follow([mark('port', MID), mark('rock', { lat: 47.02, lon: -3.45 })], [W, E], cape());
    expect(plain.ok && plain.path.length).toBeGreaterThan(2);
    // The same way, give or take the cell a turn falls in
    expect(marked.path).toHaveLength(plain.ok ? plain.path.length : 0);
    expect(Math.abs(pathLength(marked.path) - (plain.ok ? pathLength(plain.path) : 0))).toBeLessThan(0.15);
    expect(marked.zoneLegs).toEqual([]);
    expect(follow([mark('rock', destination(MID, 0, 2))]).path).toHaveLength(2);
    expect(follow([mark('port', MID), mark('light', MID)]).path).toHaveLength(2);
  });

  it('goes round a rock lying on the straight line, by little more than its ground', () => {
    const rock = mark('rock', MID, 'Roche');
    const { path } = follow([rock]);
    expect(path.length).toBeGreaterThan(2);
    expect(routeHazards(path, [rock])).toEqual([]);
    expect(pathLength(path)).toBeLessThan(haversine(W, E) + 0.6);
    expect(path[0]).toMatchObject(W);
    expect(path.at(-1)).toMatchObject(E);
  });

  for (const kind of ['wreck', 'obstruction', 'isolated'] as const)
    it(`treats a ${kind} like a rock`, () => {
      const m = mark(kind, MID);
      expect(routeHazards(follow([m]).path, [m])).toEqual([]);
    });

  it('passes a cardinal on its safe side, and only bends for one passed on the wrong side', () => {
    const north = mark('north', destination(MID, 0, 0.1), 'Nord');
    const bent = follow([north]);
    expect(routeHazards(bent.path, [north])).toEqual([]);
    expect(Math.max(...bent.path.map((p) => p.lat))).toBeGreaterThan(north.lat);
    // The same mark south of the line: the line already passes north of it
    expect(follow([mark('north', destination(MID, 180, 0.1))]).path).toHaveLength(2);
  });

  it('goes between two dangers when the gap is the only way, in its middle', () => {
    // A wall across with one gap 400 m wide, a rock on each side of it
    const g = () => syntheticGrid(BOX, (p) => Math.abs(p.lon - MID.lon) < 0.003 && Math.abs(p.lat - MID.lat) > 0.0018);
    const rocks = [mark('rock', destination(MID, 0, 0.2), 'Nord'), mark('rock', destination(MID, 180, 0.2), 'Sud')];
    const ends = [{ lat: 47.15, lon: -3.9 }, { lat: 47.15, lon: -3.5 }];
    const met = routeHazards(follow(rocks, ends, g()).path, rocks);
    expect(met.length).toBeGreaterThan(0);
    // Within a cell (100 m here) of the middle, 200 m from each rock
    for (const h of met) expect(h.distanceM).toBeGreaterThan(90);
  });

  it('goes round two rocks in open water rather than between them', () => {
    const rocks = [mark('rock', destination(MID, 0, 0.2)), mark('rock', destination(MID, 180, 0.2))];
    expect(routeHazards(follow(rocks).path, rocks)).toEqual([]);
  });

  it('leaves the water of its way whole when dangers border a slanting channel', () => {
    // Coarse cells, a channel that only goes on by diagonal moves, a rock on each side of it
    const slope = (47.3 - 47.1) / (-3.55 + 3.85);
    const g = syntheticGrid(BOX, (p) => p.lon > -3.82 && p.lon < -3.6 && Math.abs(p.lat - (47.1 + slope * (p.lon + 3.85))) > 0.0015);
    const from = { lat: 47.1, lon: -3.85 };
    const to = { lat: 47.3, lon: -3.55 };
    const at = { lat: 47.16, lon: -3.76 };
    const r = follow([mark('rock', destination(at, 135, 0.05)), mark('rock', destination(at, 315, 0.05))], [from, to], g);
    // The search by isochrones moves in this water: the two ends must still be joined in it
    expect(connected(g, r.passable, cellIndex(g, from), cellIndex(g, to))).toBe(true);
  });

  it('tells which legs were bent for a danger rather than for the coast', () => {
    expect(follow([mark('rock', MID)]).zoneLegs).toEqual([0]);
    expect(follow([mark('rock', destination(MID, 0, 2))]).zoneLegs).toEqual([]);
    const cape = followWater(syntheticGrid(BOX, (p) => p.lat > 47.1 && Math.abs(p.lon - MID.lon) < 0.02), [W, E], { ...OPTS, zones: keepOuts([mark('rock', { lat: 47.05, lon: -3.6 })]) });
    expect(cape.ok && cape.zoneLegs).toEqual([]);
  });

  it('reaches an arrival and a via point lying on a ground, without going over the mark', () => {
    const rock = mark('rock', destination(MID, 0, 0.1), 'Sur place');
    const r = follow([rock], [W, MID, E]);
    expect(r.path.filter((p) => p.user !== undefined).map((p) => p.user)).toEqual([0, 1, 2]);
    expect(r.path.find((p) => p.user === 1)).toMatchObject(MID);
    expect(r.zoneLegs).toEqual([0, 1]);
    // The via point is 100 m from the rock: nothing of the path comes nearer than about that
    expect(routeHazards(r.path, [rock])[0].distanceM).toBeGreaterThan(60);
    expect(follow([rock], [W, MID]).path.at(-1)).toMatchObject(MID);
  });

  it('does not let a passage opened for one leg carry the next one over the ground', () => {
    // Out to a point on the ground of a rock, then on past the rock: the second leg must go round it
    const rock = mark('rock', MID, 'Milieu');
    const via = destination(MID, 270, 0.2);
    const r = follow([rock], [W, via, E]);
    const second = r.path.slice(r.path.findIndex((p) => p.user === 1));
    expect(second.length).toBeGreaterThan(2);
    expect(Math.min(...routeHazards(second, [rock]).map((h) => h.distanceM))).toBeGreaterThan(150);
  });

  it('leaving from the ground of one rock does not open the ground of its neighbour', () => {
    const near = mark('rock', destination(W, 0, 0.1), 'Près');
    const next = mark('rock', destination(W, 90, 0.5), 'Voisine');
    const r = follow([near, next]);
    expect(routeHazards(r.path, [next])).toEqual([]);
  });

  it('keeps off a rock lying in the margin of a coast when there is water beside it', () => {
    // A coast along the north, the route 300 m off it (inside the margin asked), a rock on the line
    const g = syntheticGrid(BOX, (p) => p.lat > 47.2027);
    const rock = mark('rock', MID, 'Sous la côte');
    const r = followWater(g, [W, E], { marginKm: 0.6, maxSnapKm: 3, zones: keepOuts([rock]) });
    expect(r.ok && routeHazards(r.path, [rock])).toEqual([]);
  });

  it('opens a forced crossing on both sides of the way, near a coast as well', () => {
    // A channel 500 m wide closed by the grounds of two rocks; land a few cells away on each side
    const g = syntheticGrid(BOX, (p) => Math.abs(p.lat - MID.lat) > 0.00225 && Math.abs(p.lon - MID.lon) < 0.05);
    const rocks = [mark('rock', destination(MID, 0, 0.12)), mark('rock', destination(MID, 180, 0.12))];
    const r = follow(rocks, [W, E], g);
    // A way in a few legs, not a staircase of cells
    expect(r.path.length).toBeLessThan(12);
  });

  it('still leaves from a point lying on the ground of a danger, away from it', () => {
    const rock = mark('rock', destination(W, 90, 0.1), 'Devant');
    const r = follow([rock]);
    expect(r.snaps).toEqual([]);
    expect(r.path[0]).toMatchObject(W);
    // Only the start itself is near the rock: nothing nearer further on
    const [h] = routeHazards(r.path, [rock]);
    expect(h.distanceM).toBeGreaterThan(60);
    expect(h.alongKm).toBeLessThan(0.3);
  });

  it('does not let the passage opened near a harbour reopen the ground of a rock beside it', () => {
    // A harbour mouth 300 m wide in a coast, and a rock 500 m off its axis outside
    const coast = (p: LatLon) => p.lon < -3.85 && !box(47.1985, -4, 47.2015, 0)(p);
    const g = syntheticGrid(BOX, coast);
    const rock = mark('rock', { lat: 47.2045, lon: -3.842 }, 'Basse');
    const to = { lat: 47.26, lon: -3.80 };
    const { path } = follow([rock], [{ lat: 47.2, lon: -3.86 }, to], g);
    expect(routeHazards(path, [rock])).toEqual([]);
  });
});

describe('the ground written in the table of the search', () => {
  it('is graded from the mark to the edge, and absent beyond', () => {
    const g = createGrid({ south: 47.98, north: 48.02, west: -5.03, east: -4.97 }, 2 ** 20);
    g.cells.fill(WATER);
    const at = { lat: 48, lon: -5 };
    const keep = keepTable(g, keepOuts([mark('rock', at)]), 20);
    const cost = (m: number) => keep[cellIndex(g, destination(at, 90, m / 1000))];
    expect(cost(0)).toBe(1);
    expect(cost(140)).toBeGreaterThan(cost(40));
    expect(cost(DANGER_M - 10)).toBeGreaterThanOrEqual(17);
    expect(cost(DANGER_M - 10)).toBeLessThan(20);
    expect(cost(DANGER_M + 60)).toBe(OFF_GROUND);
  });

  it('keeps grades within 1 to wanted - 1 when the margin is only a few cells', () => {
    const g = createGrid({ south: 47.98, north: 48.02, west: -5.03, east: -4.97 }, 2 ** 20);
    g.cells.fill(WATER);
    const keep = keepTable(g, keepOuts([mark('rock', { lat: 48, lon: -5 }), mark('south', { lat: 48.01, lon: -5 })]), 4);
    const grades = new Set(keep);
    grades.delete(OFF_GROUND);
    expect([...grades].sort()).toEqual([1, 2, 3]);
  });

  it('keeps off the cell of a danger, and one behind a cardinal, on a mask too coarse to show their ground', () => {
    const g = createGrid({ south: 46, north: 49, west: -6, east: -2 }, 2 ** 15);
    g.cells.fill(WATER);
    expect(cellKm(g, 47.5)).toBeGreaterThan(0.7);
    const at = { lat: 47.512, lon: -4.03 };
    expect(keepTable(g, keepOuts([mark('rock', at)]), 5)[cellIndex(g, at)]).toBe(1);
    const behind = keepTable(g, keepOuts([mark('north', at)]), 5);
    expect(behind[cellIndex(g, destination(at, 180, 0.28))]).not.toBe(OFF_GROUND);
    expect(cellIndex(g, destination(at, 180, 0.28))).not.toBe(cellIndex(g, at));
  });
});
