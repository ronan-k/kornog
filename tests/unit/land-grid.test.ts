import { describe, expect, it } from 'vitest';
import { bearing, destination, haversine, pathLength } from '../../src/tools/geo';
import { cellIndex, cellKm, connected, createGrid, distanceField, fieldAt, LAND, nextInSight, segmentClear, stateAt, UNKNOWN, WATER } from '../../src/tools/routing/land-grid';
import { BOX, bayTrap, box, headland, island, strait, syntheticGrid } from './land-helpers';
import { followWater } from '../../src/tools/routing/water-path';

const W = { lat: 47.2, lon: -3.9 };
const E = { lat: 47.2, lon: -3.5 };
const open = (g: { cells: Uint8Array }) => Uint8Array.from(g.cells, (c) => (c === LAND ? 0 : 1));

describe('land grid', () => {
  it('starts unknown, and says land outside nothing it covers', () => {
    const g = createGrid(BOX, 2 ** 18);
    expect(stateAt(g, W)).toBe(UNKNOWN);
    expect(stateAt(g, { lat: 10, lon: 10 })).toBe(UNKNOWN);
    expect(cellKm(g, 47.2)).toBeCloseTo((40030 * Math.cos((47.2 * Math.PI) / 180)) / 2 ** 18, 2);
  });
  it('sees an obstacle thinner than any sampling step', () => {
    const g = syntheticGrid(BOX, () => false);
    // a wall one cell wide
    const x = Math.floor(g.w / 2);
    for (let y = 0; y < g.h; y++) g.cells[y * g.w + x] = LAND;
    expect(segmentClear(g, open(g), W, E)).toBe(false);
    expect(segmentClear(g, open(g), W, { lat: 47.3, lon: -3.8 })).toBe(true);
  });
  it('refuses a segment that leaves the mask', () => {
    const g = syntheticGrid(BOX, () => false);
    expect(segmentClear(g, open(g), W, { lat: 47.2, lon: -5 })).toBe(false);
  });
  it('follows the great circle, not the straight line on the map, on a long leg', () => {
    const g = syntheticGrid({ south: 49, west: -10, north: 52, east: 10 }, () => false, 2 ** 13);
    const a = { lat: 50, lon: -9 };
    const b = { lat: 50, lon: 9 };
    // The great circle climbs to about 50.35 in the middle: an islet there is hit, one on the parallel is not
    const onArc = syntheticGrid({ south: 49, west: -10, north: 52, east: 10 }, box(50.3, -0.2, 50.4, 0.2), 2 ** 13);
    const onParallel = syntheticGrid({ south: 49, west: -10, north: 52, east: 10 }, box(49.9, -0.2, 50.1, 0.2), 2 ** 13);
    expect(segmentClear(g, open(g), a, b)).toBe(true);
    expect(segmentClear(onArc, open(onArc), a, b)).toBe(false);
    expect(segmentClear(onParallel, open(onParallel), a, b)).toBe(true);
  });
  it('works across the 180th meridian', () => {
    const g = syntheticGrid({ south: -18, west: 179.5, north: -17.5, east: 180.5 }, (p) => Math.abs(p.lon) > 179.98 && p.lat > -17.7, 2 ** 16);
    const a = { lat: -17.65, lon: 179.7 };
    const b = { lat: -17.65, lon: -179.7 };
    expect(segmentClear(g, open(g), a, b)).toBe(false);
    expect(segmentClear(g, open(g), { ...a, lat: -17.8 }, { ...b, lat: -17.8 })).toBe(true);
  });
  it('measures the remaining distance by water', () => {
    const g = syntheticGrid(BOX, headland);
    const ok = open(g);
    const f = distanceField(g, ok, E);
    const d = fieldAt(g, f, W)!;
    const around = pathLength([W, { lat: 47.1, lon: -3.72 }, { lat: 47.1, lon: -3.68 }, E]);
    expect(d).toBeGreaterThan(haversine(W, E));
    expect(d).toBeGreaterThan(around * 0.98);
    expect(d).toBeLessThan(around * 1.09);
    expect(fieldAt(g, f, { lat: 47.2, lon: -3.7 })).toBeNull();
    // and points at the cape, not at the destination behind it
    const hd = bearing(W, nextInSight(g, ok, f, W)!);
    expect(Math.abs(hd - bearing(W, { lat: 47.1, lon: -3.72 }))).toBeLessThan(4);
  });
});

describe('followWater', () => {
  const run = (isLand: (p: { lat: number; lon: number }) => boolean, pts = [W, E], marginKm = 0.2) => {
    const g = syntheticGrid(BOX, isLand);
    return { g, r: followWater(g, pts, { marginKm, maxSnapKm: 3 }) };
  };
  const clear = (g: ReturnType<typeof syntheticGrid>, path: { lat: number; lon: number }[]) => path.slice(1).every((p, i) => segmentClear(g, open(g), path[i], p));

  it('leaves a clear leg alone', () => {
    const { r } = run(() => false);
    expect(r.ok && r.path).toEqual([{ ...W, user: 0 }, { ...E, user: 1 }]);
  });
  it.each([['headland', headland], ['island', island], ['bay trap', bayTrap], ['strait', strait]] as const)('goes round: %s', (name, land) => {
    const start = name === 'bay trap' ? { lat: 47.2, lon: -3.75 } : W;
    const { g, r } = run(land, [start, E]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(clear(g, r.path)).toBe(true);
    expect(r.path.length).toBeGreaterThan(2);
    expect(r.path.length).toBeLessThanOrEqual(7);
    expect(r.path[0]).toMatchObject({ ...start, user: 0 });
    expect(r.path.at(-1)).toMatchObject({ ...E, user: 1 });
  });
  it('stays close to the shortest way round, at the asked distance from the coast', () => {
    const { r } = run(headland);
    if (!r.ok) throw new Error('no path');
    const best = pathLength([W, { lat: 47.1, lon: -3.72 }, { lat: 47.1, lon: -3.68 }, E]);
    expect(pathLength(r.path)).toBeLessThan(best * 1.02);
    // Nearest any sample comes to the cape's tip
    let min = Infinity;
    for (let i = 1; i < r.path.length; i++) {
      const [a, b] = [r.path[i - 1], r.path[i]];
      for (let k = 0; k <= 200; k++) {
        const p = destination(a, bearing(a, b), (haversine(a, b) * k) / 200);
        min = Math.min(min, haversine(p, { lat: 47.1, lon: Math.max(-3.72, Math.min(-3.68, p.lon)) }));
      }
    }
    expect(min).toBeGreaterThan(0.12); // 0.2 less half a cell of rasterising and the slack that saves a waypoint
  });
  it('moves a start on land to the nearest navigable water and says how far', () => {
    const { g, r } = run(headland, [{ lat: 47.2, lon: -3.717 }, E]);
    if (!r.ok) throw new Error('no path');
    expect(r.snaps).toHaveLength(1);
    expect(r.snaps[0].index).toBe(0);
    expect(r.snaps[0].km).toBeLessThan(0.6);
    expect(stateAt(g, r.path[0])).toBe(WATER);
  });
  it('does not snap into a pond that leads nowhere', () => {
    const pond = box(47.198, -3.705, 47.202, -3.695);
    const { r } = run((p) => headland(p) && !pond(p), [{ lat: 47.2, lon: -3.7 }, E]);
    if (!r.ok) throw new Error('no path');
    expect(r.snaps[0].km).toBeGreaterThan(1);
  });
  it('refuses a point too far inland, and names it', () => {
    const { r } = run(box(47, -3.6, 47.4, -3.4), [W, { lat: 47.2, lon: -3.5 }]);
    expect(r).toMatchObject({ ok: false, reason: 'inland', index: 1 });
  });
  it('says there is no way by water when the points are cut off', () => {
    const { r } = run(box(0, -3.71, 90, -3.69));
    expect(r).toMatchObject({ ok: false, reason: 'no-way' });
  });
  it('keeps the user’s own middle points', () => {
    const mid = { lat: 47.35, lon: -3.8 };
    const { r } = run(headland, [W, mid, E]);
    if (!r.ok) throw new Error('no path');
    expect(r.path.filter((p) => p.user !== undefined).map((p) => p.user)).toEqual([0, 1, 2]);
    expect(r.path[1]).toMatchObject({ ...mid, user: 1 });
  });
  it('reports water that could not be checked instead of calling it clear', () => {
    const g = syntheticGrid(BOX, () => false);
    for (let i = 0; i < g.cells.length; i++) if (i % g.w > g.w / 2) g.cells[i] = UNKNOWN;
    const r = followWater(g, [W, E], { marginKm: 0.2, maxSnapKm: 3 });
    expect(r.ok && r.unknown).toBe(true);
  });
});

describe('whether water leads there', () => {
  it.each([['headland', headland], ['island', island], ['bay trap', bayTrap], ['strait', strait], ['a wall across', (p: { lat: number; lon: number }) => Math.abs(p.lon + 3.7) < 0.01]] as const)('says the same as the distances: %s', (_, land) => {
    const g = syntheticGrid(BOX, land);
    const ok = open(g);
    const field = distanceField(g, ok, E);
    const to = cellIndex(g, E);
    for (let c = 0; c < ok.length; c += 997) expect(connected(g, ok, c, to)).toBe(Number.isFinite(field[c]));
  });
  it('a corner of land touching another closes the way', () => {
    const g = syntheticGrid(BOX, () => true);
    const ok = open(g);
    ok[0] = ok[g.w + 1] = 1;
    expect(connected(g, ok, 0, g.w + 1)).toBe(false);
    ok[1] = 1;
    expect(connected(g, ok, 0, g.w + 1)).toBe(true);
  });
});
