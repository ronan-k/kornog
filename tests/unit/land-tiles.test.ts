import { describe, expect, it, vi } from 'vitest';
import { PbfWriter } from 'pbf';
import { samplePolyline } from '../../src/tools/geo';
import { cellKm, createGrid, LAND, mercX, mercY, pathClear, pointOf, stateAt, UNKNOWN, WATER } from '../../src/tools/routing/land-grid';
import { decodeWater, LandUnavailableError, maskBox, MAX_BASE_TILES, MAX_CELLS, paintTile, planMask, routeByWater, type WaterShapes } from '../../src/tools/routing/land-tiles';

const ring = (...xy: number[]) => Float32Array.from(xy);
const rect = (x0: number, y0: number, x1: number, y1: number) => ring(x0, y0, x1, y0, x1, y1, x0, y1);
const FULL = rect(-0.1, -0.1, 1.1, 1.1);
/** Tile z8/x125/y89 covers part of the Bay of Biscay; one cell is 1/64 of it here. */
const [Z, X, Y] = [8, 125, 89];
const N = 64;
const tileGrid = () => ({ ...createGrid({ south: 0, west: 0, north: 1, east: 1 }, 2 ** Z * N), x0: X * N, y0: Y * N, w: N, h: N, cells: new Uint8Array(N * N).fill(UNKNOWN) });
const paint = (shapes: WaterShapes) => {
  const g = tileGrid();
  paintTile(g, Z, X, Y, shapes);
  return (x: number, y: number) => g.cells[y * N + x];
};

describe('paintTile', () => {
  it('water polygon, land elsewhere', () => {
    const at = paint([[rect(0, 0, 0.5, 1.1)]]);
    expect(at(10, 10)).toBe(WATER);
    expect(at(31, 10)).toBe(WATER);
    expect(at(32, 10)).toBe(LAND);
  });
  it('an island is a hole', () => {
    const at = paint([[FULL, rect(0.25, 0.25, 0.5, 0.5)]]);
    expect(at(20, 20)).toBe(LAND);
    expect(at(40, 40)).toBe(WATER);
  });
  it('a cell partly on land is land: the doubt goes against going there', () => {
    const at = paint([[rect(-0.1, -0.1, 10.6 / N, 1.1)]]);
    expect(at(9, 5)).toBe(WATER);
    expect(at(10, 5)).toBe(LAND);
  });
  it('an islet smaller than a cell still marks it', () => {
    const at = paint([[FULL, rect(20.3 / N, 20.3 / N, 20.7 / N, 20.7 / N)]]);
    expect(at(20, 20)).toBe(LAND);
    expect(at(21, 20)).toBe(WATER);
  });
  it('two waters that touch leave no wall between them', () => {
    const at = paint([[rect(-0.1, -0.1, 20.4 / N, 1.1)], [rect(20.4 / N, -0.1, 1.1, 1.1)]]);
    expect(at(20, 5)).toBe(WATER);
  });
  it('no water at all: land', () => {
    expect(paint([])(5, 5)).toBe(LAND);
  });
});

/** A minimal vector tile with one polygon per given class. */
function tile(features: { props: Record<string, string | number> }[], layer = 'water'): Uint8Array {
  const pbf = new PbfWriter();
  const zz = (n: number) => (n << 1) ^ (n >> 31);
  pbf.writeMessage(3, (_: null, l) => {
    l.writeVarintField(15, 2);
    l.writeStringField(1, layer);
    l.writeVarintField(5, 4096);
    const keys: string[] = [];
    const values: (string | number)[] = [];
    for (const f of features) {
      const tags: number[] = [];
      for (const [k, v] of Object.entries(f.props)) {
        tags.push(keys.push(k) - 1, values.push(v) - 1);
      }
      l.writeMessage(2, (__: null, w) => {
        w.writePackedVarint(2, tags);
        w.writeVarintField(3, 3);
        w.writePackedVarint(4, [9, zz(0), zz(0), 26, zz(4096), zz(0), zz(0), zz(4096), zz(-4096), zz(0), 15]);
      }, null);
    }
    for (const k of keys) l.writeStringField(3, k);
    for (const v of values) l.writeMessage(4, (__: null, w) => (typeof v === 'string' ? w.writeStringField(1, v) : w.writeVarintField(5, v)), null);
  }, null);
  return pbf.finish();
}

describe('decodeWater', () => {
  it('keeps seas, lakes and rivers in tile units', () => {
    const shapes = decodeWater(tile([{ props: { class: 'ocean' } }, { props: { class: 'river' } }]))!;
    expect(shapes).toHaveLength(2);
    expect(Math.max(...shapes[0][0])).toBe(1);
  });
  it('drops pools, dry beds and water in tunnels', () => {
    expect(decodeWater(tile([{ props: { class: 'swimming_pool' } }, { props: { class: 'lake', intermittent: 1 } }, { props: { class: 'river', brunnel: 'tunnel' } }]))).toEqual([]);
  });
  it('a tile with other layers only is land; an empty answer is no answer', () => {
    expect(decodeWater(tile([{ props: { class: 'x' } }], 'landuse'))).toEqual([]);
    expect(decodeWater(new Uint8Array(0))).toBeNull();
  });
});

describe('planMask', () => {
  it.each([
    ['a harbour hop', [{ lat: 48.33, lon: -4.6 }, { lat: 48.36, lon: -4.5 }]],
    ['a coastal day', [{ lat: 48.38, lon: -4.49 }, { lat: 48.1, lon: -4.33 }]],
    ['a crossing', [{ lat: 43.29, lon: 5.35 }, { lat: 42.57, lon: 8.76 }]],
    ['an ocean', [{ lat: 48, lon: -5 }, { lat: 40.5, lon: -73.8 }]]
  ])('keeps tiles and cells bounded for %s', (_name, pts) => {
    const m = planMask(pts, 14);
    expect(m.tiles.length).toBeGreaterThan(0);
    expect(m.tiles.length).toBeLessThanOrEqual(MAX_BASE_TILES);
    expect(m.grid.w * m.grid.h).toBeLessThanOrEqual(MAX_CELLS);
  });
  it('is finer on a short route than on a long one', () => {
    const short = planMask([{ lat: 48.33, lon: -4.6 }, { lat: 48.36, lon: -4.5 }], 14);
    const long = planMask([{ lat: 48, lon: -5 }, { lat: 40.5, lon: -73.8 }], 14);
    expect(cellKm(short.grid, 48)).toBeLessThan(0.03);
    expect(cellKm(long.grid, 48)).toBeGreaterThan(0.5);
  });
  it('covers the antimeridian the short way', () => {
    const m = planMask([{ lat: -17.7, lon: 179.5 }, { lat: -17.7, lon: -179.5 }], 14);
    expect(stateAt(m.grid, { lat: -17.7, lon: 180 })).toBe(UNKNOWN);
    expect(m.grid.w * cellKm(m.grid, -17.7)).toBeLessThan(300);
    for (const t of m.tiles) expect(t.x).toBeLessThan(2 ** t.z);
  });
});

describe('routeByWater', () => {
  const A = { lat: 46.5, lon: -4.6 };
  const B = { lat: 46.5, lon: -4.2 };
  const src = { template: 'https://t/{z}/{x}/{y}.pbf', maxZoom: 14 };
  const WALL = { w: -4.42, e: -4.38, s: 46.45, n: 46.55 };
  const lonX = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
  const latY = (lat: number, z: number) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
  };
  /** Sea everywhere with one island, present in the tiles from zoom `from` up. */
  const sea = (from: number) => async (z: number, x: number, y: number): Promise<WaterShapes | null> =>
    z < from ? [[FULL]] : [[FULL, rect(lonX(WALL.w, z) - x, latY(WALL.n, z) - y, lonX(WALL.e, z) - x, latY(WALL.s, z) - y)]];

  it('goes round land the tiles show', async () => {
    const r = await routeByWater([A, B], src, { readTile: sea(0) });
    expect(r.ok && r.path.length).toBeGreaterThan(2);
    expect(r.ok && r.unknown).toBe(false);
  });
  it('goes round an island on the 180th meridian, by the short way', async () => {
    const from = { lat: -17, lon: 179.6 };
    const to = { lat: -17.2, lon: -179.5 };
    // The island as each side of the meridian knows it
    const halves = [[179.95, 180], [-180, -179.95]];
    const readTile = async (z: number, x: number, y: number): Promise<WaterShapes> => {
      const cut = (v: number) => Math.max(-0.1, Math.min(1.1, v));
      return [[FULL, ...halves.map(([w, e]) => [cut(lonX(w, z) - x), cut(latY(-16.95, z) - y), cut(lonX(e, z) - x), cut(latY(-17.3, z) - y)] as const).filter(([x0, y0, x1, y1]) => x1 > x0 && y1 > y0).map((c) => rect(...c))]];
    };
    const r = await routeByWater([from, to], src, { readTile });
    if (!r.ok) throw new Error(r.reason);
    expect(r.unknown).toBe(false);
    expect(r.path.length).toBeGreaterThan(2);
    expect(r.path.every((p) => Math.abs(p.lon) > 179)).toBe(true);
    expect(pathClear(r.grid, Uint8Array.from(r.grid.cells, (c) => (c === LAND ? 0 : 1)), r.path)).toBe(true);
  });
  it('finds with finer tiles an island the first zoom left out', async () => {
    const r = await routeByWater([A, B], src, { readTile: sea(12) });
    if (!r.ok) throw new Error('no path');
    expect(r.path.length).toBeGreaterThan(2);
    expect(pathClear(r.grid, Uint8Array.from(r.grid.cells, (c) => (c === LAND ? 0 : 1)), r.path)).toBe(true);
    expect(stateAt(r.grid, { lat: 46.549, lon: -4.4 })).toBe(LAND);
  });
  for (const side of ['west', 'east'] as const)
    it(`sees new land in a fine tile that the ${side} edge of the mask cuts`, async () => {
      const [from, to] = [{ lat: 47, lon: -4 }, { lat: 47.3, lon: -4 }];
      const edge = maskBox([from, to])[side];
      const n = 2 ** 14;
      const x = Math.floor(mercX(edge, n)) + (side === 'west' ? 1 : 0);
      const inner = (x / n) * 360 - 180;
      const island = (z: number, tx: number, ty: number, w: number, s: number, e: number, north: number) => {
        const cut = (v: number) => Math.max(-0.1, Math.min(1.1, v));
        const [x0, y0, x1, y1] = [cut(lonX(w, z) - tx), cut(latY(north, z) - ty), cut(lonX(e, z) - tx), cut(latY(s, z) - ty)];
        return x1 > x0 && y1 > y0 ? [rect(x0, y0, x1, y1)] : [];
      };
      const mid = (edge + inner) / 2;
      // A wall whose only gap is the tile on the edge, and in that gap an islet that only the finest tiles show
      const readTile = async (z: number, tx: number, ty: number): Promise<WaterShapes> => [
        [FULL, ...(side === 'west' ? island(z, tx, ty, inner - 0.001, 47.14, -3, 47.16) : island(z, tx, ty, -5, 47.14, inner + 0.001, 47.16)), ...(z === 14 ? island(z, tx, ty, mid - 0.0035, 47.1485, mid + 0.0035, 47.1515) : [])]
      ];
      const r = await routeByWater([from, to], src, { readTile, marginKm: 0.05 });
      if (!r.ok) throw new Error(r.reason);
      expect(r.fineZoom).toBe(14);
      expect(pathClear(r.grid, Uint8Array.from(r.grid.cells, (c) => (c === LAND ? 0 : 1)), r.path)).toBe(true);
    });
  for (const marginKm of [0.1852, 0.463, 1.852])
    it(`reads every fine tile the path crosses, corners included (${marginKm} km from the coast)`, async () => {
      for (let k = 0; k < 14; k++) {
        const reads = new Set<string>();
        const readTile = async (z: number, x: number, y: number): Promise<WaterShapes> => (reads.add(`${z}/${x}/${y}`), [[FULL]]);
        const r = await routeByWater([{ lat: 46 + k * 0.05, lon: -7 }, { lat: 47.5 + k * 0.09, lon: -4 + k * 0.02 }], { template: '', maxZoom: 14 }, { readTile, marginKm });
        if (!r.ok) throw new Error(r.reason);
        const n = 2 ** r.fineZoom;
        const crossed = new Set(samplePolyline(r.path, 0.005).map((p) => `${r.fineZoom}/${Math.floor(mercX(p.lon, n))}/${Math.floor(mercY(p.lat, n))}`));
        expect([...crossed].filter((t) => !reads.has(t))).toEqual([]);
      }
    }, 60_000);
  it('says the coast is unchecked where a tile is missing', async () => {
    const r = await routeByWater([A, B], src, { readTile: async (z, x, y) => (lonX(-4.4, z) >= x && lonX(-4.4, z) < x + 1 ? null : sea(20)(z, x, y)) });
    expect(r.ok && r.unknown).toBe(true);
  });
  it('fails as unavailable, not as clear, when no tile can be read', async () => {
    await expect(routeByWater([A, B], src, { readTile: async () => null })).rejects.toBeInstanceOf(LandUnavailableError);
  });
  it('stops when aborted', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const readTile = vi.fn(sea(0));
    await expect(routeByWater([A, B], src, { readTile, signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(readTile).not.toHaveBeenCalled();
  });
  it('looks wider when the way round leaves the first area', async () => {
    // A cape that runs far south of both points
    const cape = async (z: number, x: number, y: number): Promise<WaterShapes | null> => [[FULL, rect(lonX(-4.42, z) - x, latY(60, z) - y, lonX(-4.38, z) - x, latY(46.1, z) - y)]];
    const r = await routeByWater([A, B], src, { readTile: cape });
    if (!r.ok) throw new Error('no path');
    expect(Math.min(...r.path.map((p) => p.lat))).toBeLessThan(46.1);
  });
  it('looks as far as round a whole peninsula', async () => {
    const box = planMask([A, B], 14, 4.5).grid;
    const tip = pointOf(box, 0, box.h).lat;
    const cape = async (z: number, x: number, y: number): Promise<WaterShapes | null> => [[FULL, rect(lonX(-4.42, z) - x, latY(60, z) - y, lonX(-4.38, z) - x, latY(tip, z) - y)]];
    const r = await routeByWater([A, B], src, { readTile: cape });
    if (!r.ok) throw new Error('no path');
    expect(Math.min(...r.path.map((p) => p.lat))).toBeLessThan(tip);
  });
  it('leaves a harbour that a coarse mask closes, and says how far the water is', async () => {
    // Across an ocean a cell is kilometres wide: the start is six cells inside the land
    const far = { lat: 46.5, lon: -50 };
    const km = cellKm(planMask([A, far], 14).grid, 46.5);
    const shore = A.lon - (6 * km) / (111.2 * Math.cos((46.5 * Math.PI) / 180));
    const coast = async (z: number, x: number): Promise<WaterShapes | null> => [[FULL, rect(lonX(shore, z) - x, -9, lonX(20, z) - x, 9)]];
    const r = await routeByWater([A, far], src, { readTile: coast });
    if (!r.ok) throw new Error('no path');
    expect(r.snaps[0].km).toBeGreaterThan(5 * km);
    expect(r.snaps[0].km).toBeLessThan(8 * km);
  });
});
