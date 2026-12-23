import { describe, expect, it } from 'vitest';
import { destination, haversine, KM_PER_NM, pathLength, type LatLon } from '../../src/tools/geo';
import { BUILTIN_POLARS } from '../../src/tools/polars';
import { isochroneRoute, type IsochroneInput } from '../../src/tools/routing/isochrone';
import { cellsWhere, LAND, pathClear, pointOf, WATER, type LandGrid } from '../../src/tools/routing/land-grid';
import { followWater } from '../../src/tools/routing/water-path';
import type { WindFn } from '../../src/tools/routing/wind';
import { BOX, bayTrap, box, headland, island, strait, syntheticGrid } from './land-helpers';

const H = 3_600_000;
const DEP = Date.UTC(2026, 11, 19, 8);
const W = { lat: 47.2, lon: -3.9 };
const E = { lat: 47.2, lon: -3.5 };
const uniform = (twsKn: number, twd: number): WindFn => () => ({ twsKn, twd });
const water = (g: LandGrid) => cellsWhere(g, (s) => s !== LAND);

function sail(isLand: (p: LatLon) => boolean, over: Partial<IsochroneInput> = {}) {
  const grid = syntheticGrid(BOX, isLand);
  const [start, end] = [over.start ?? W, over.end ?? E];
  const way = followWater(grid, [start, end], { marginKm: 0.2, maxSnapKm: 3 });
  if (!way.ok) throw new Error(way.reason);
  const r = isochroneRoute({ start, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, 0), land: { grid, passable: way.passable }, ...over });
  return { grid, way, r };
}

const WINDS = [['beam', 0], ['head', 90], ['following', 270], ['close', 50]] as const;
const SHAPES = [['headland', headland, W], ['island', island, W], ['strait', strait, W], ['bay trap', bayTrap, { lat: 47.2, lon: -3.75 }]] as const;

describe('isochroneRoute with land', () => {
  for (const [shape, land, start] of SHAPES)
    for (const [wind, twd] of WINDS)
      it(`${shape}, ${wind} wind: arrives without touching land`, () => {
        const { grid, way, r } = sail(land, { start, wind: uniform(12, twd) });
        expect(r.ok ? 'ok' : r.error.message).toBe('ok');
        if (!r.ok) return;
        expect(pathClear(grid, water(grid), r.path)).toBe(true);
        expect(r.path[0]).toMatchObject(start);
        expect(r.path.at(-1)).toMatchObject(E);
        // A sensible route: not much longer than the shortest way, tacking aside
        expect(r.distKm).toBeLessThan(pathLength(way.path) * (twd === 0 || twd === 270 ? 1.15 : 1.7));
        for (let i = 1; i < r.path.length; i++) expect(r.path[i].tMs).toBeGreaterThan(r.path[i - 1].tMs);
      });

  it('refuses a tack point on land in the final approach', () => {
    // Dead to windward along a channel 700 m wide: the two long boards would leave it
    const channel = (p: LatLon) => !box(47.197, -4, 47.2035, -3)(p);
    const { grid, r } = sail(channel, { start: { lat: 47.2, lon: -3.56 }, wind: uniform(12, 90) });
    expect(r.ok ? 'ok' : r.error.message).toBe('ok');
    if (r.ok) expect(pathClear(grid, water(grid), r.path)).toBe(true);
  });

  it('counts the time of every change of tack it reports in a passage, beating included', () => {
    // North up a passage 200 m wide, then east, close to the wind
    const bend = (p: LatLon) => !box(47.1, -3.8026, 47.2, -3.8)(p) && !box(47.1982, -3.8026, 47.2, -3.6)(p);
    const [start, end] = [{ lat: 47.12, lon: -3.8013 }, { lat: 47.1991, lon: -3.65 }];
    const eta = (loss: number) => {
      const { r } = sail(bend, { start, end, wind: uniform(12, 80), settings: { tackLossS: loss, gybeLossS: loss } });
      if (!r.ok) throw new Error(r.error.message);
      return r;
    };
    const [free, dear] = [eta(0), eta(120)];
    expect(dear.path.some((p) => p.mode === 'tack')).toBe(true);
    expect(dear.lostS).toBeGreaterThan(0);
    expect((dear.etaMs - free.etaMs) / 1000).toBeCloseTo(dear.lostS, -1);
  });

  it('gets out of crooked creeks one to three cells wide, where every line grazes the banks', () => {
    // A small generator, so that the creeks are the same at every run
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    // The last ones once left the way open to the first path but not to the search
    const known = [562516121, 995920912, 1441423305, 2071681257, 307054047];
    const widths = [3, 2, 2, 3, 2];
    for (let n = 0; n < 65; n++) {
      const wide = widths[n - 60] ?? 1 + (n % 3);
      seed = known[n - 60] ?? seed;
      const creek = syntheticGrid(BOX, () => false);
      for (let y = 0; y < creek.h; y++) for (let x = 0; x < 120; x++) creek.cells[y * creek.w + x] = LAND;
      let [x, y] = [60, 200];
      const start = pointOf(creek, x + rnd(), y + rnd());
      while (x < 121) {
        for (let i = 0; i < wide; i++) for (let j = 0; j < wide; j++) creek.cells[(y + j) * creek.w + x + i] = WATER;
        if (rnd() < 0.55) x++;
        else y += rnd() < 0.7 ? 1 : -1;
      }
      const way = followWater(creek, [start, E], { marginKm: 0.2, maxSnapKm: 3 });
      if (!way.ok) throw new Error(way.reason);
      const r = isochroneRoute({ start, end: E, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, 360 * rnd()), land: { grid: creek, passable: way.passable } });
      expect(r.ok ? 'ok' : `creek ${n}: ${r.error.message}`).toBe('ok');
      if (r.ok) expect(pathClear(creek, water(creek), r.path)).toBe(true);
    }
  }, 30_000);

  it('checks where the current carries the boat', () => {
    const { grid, r } = sail(headland, { current: () => ({ kn: 2, to: 0 }) });
    expect(r.ok && pathClear(grid, water(grid), r.path)).toBe(true);
  });

  it('open water: no worse than without a mask', () => {
    for (const twd of [0, 90, 200]) {
      const { r } = sail(() => false, { wind: uniform(12, twd) });
      const free = isochroneRoute({ start: W, end: E, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, twd) });
      if (!r.ok || !free.ok) throw new Error('no route');
      expect((r.etaMs - DEP) / (free.etaMs - DEP)).toBeLessThan(1.03);
    }
  });

  it('says so when no water leads there', () => {
    const grid = syntheticGrid(BOX, box(0, -3.71, 90, -3.69));
    const r = isochroneRoute({ start: W, end: E, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, 0), land: { grid, passable: water(grid) } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('no-way');
  });

  it('draws the isochrones as lines that do not run over land', () => {
    const { grid, r } = sail(island);
    if (!r.ok) throw new Error('no route');
    expect(r.isochroneLines.length).toBeGreaterThan(0);
    for (const line of r.isochroneLines) {
      expect(line.length).toBeGreaterThan(1);
      expect(pathClear(grid, water(grid), line)).toBe(true);
    }
  });

  it('keeps the isochrones at the asked interval, and few legs', () => {
    const { r } = sail(headland, { stepMs: H });
    if (!r.ok) throw new Error('no route');
    expect(r.isochrones.length).toBe(Math.floor((r.etaMs - DEP) / H));
    expect(r.path.length).toBeLessThan(15);
  });

  it('is fast enough for a coastal day', () => {
    const g = syntheticGrid({ south: 46.5, west: -5, north: 48, east: -2 }, (p) => box(46.8, -3.6, 48, -3.4)(p) || haversine(p, { lat: 46.7, lon: -4 }) < 8);
    const start = { lat: 47.5, lon: -4.6 };
    const end = destination({ lat: 47.5, lon: -3.2 }, 90, 20 * KM_PER_NM);
    const way = followWater(g, [start, end], { marginKm: 0.2, maxSnapKm: 3 });
    if (!way.ok) throw new Error(way.reason);
    // Processor time: other programs on the machine do not count
    const t = process.cpuUsage();
    const r = isochroneRoute({ start, end, departureMs: DEP, polar: BUILTIN_POLARS[1], efficiency: 0.85, wind: uniform(12, 90), land: { grid: g, passable: way.passable } });
    expect(r.ok).toBe(true);
    expect(process.cpuUsage(t).user / 1000).toBeLessThan(5000);
  }, 30_000);
});
