/**
 * The land mask, built in the browser from the basemap's own vector tiles (OpenMapTiles schema,
 * `water` source layer). A first set of tiles covers the route's area at a zoom that keeps their
 * number bounded; then the tiles along the path found are read again at a much finer zoom, because
 * the coarse ones leave out small islands, and the path is recomputed until nothing new turns up.
 *
 * A cell partly on land is land, but a strip of land thinner than a quarter of a cell (a dyke, a mole) can be missed. A tile that cannot be read leaves its
 * cells unknown, which the caller must say. The mask knows the drawn coastline and nothing else:
 * no depths, rocks awash, drying areas, bridges, locks or dams.
 */
import { L } from '../../i18n';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { withTimeout } from '../../data/timeout';
import { pathLength, KM_PER_NM, samplePolyline, type LatLon } from '../geo';
import { cellKm, cellsWhere, createGrid, LAND, mercX, mercY, pathClear, UNKNOWN, WATER, type LandGrid } from './land-grid';
import { reducedStretches, type Reduced } from './clearance';
import type { KeepOut } from './keep-out';
import { followWater, type WaterPathFail, type WaterPathOk } from './water-path';

/** Tiles read for the area, at most; the zoom follows from it. */
export const MAX_BASE_TILES = 64;
/** Finer tiles read along the path, at most, each time the path changes. */
export const MAX_FINE_TILES = 80;
/** Cells in the mask, at most; the cell size follows from it (25 m at best). */
export const MAX_CELLS = 6_000_000;
const MIN_CELL_POWER = 9;
const MAX_CELL_POWER = 20;
const MAX_BASE_ZOOM = 12;
/** The path keeps this far from the drawn coast where there is room, unless asked otherwise. */
export const COAST_MARGIN_KM = 0.25 * KM_PER_NM;
/** A point on land is moved to water at most this far away (or a few cells, on a coarse mask). */
export const MAX_SNAP_KM = 3;
const TILE_TIMEOUT_MS = 12_000;
const PARALLEL = 8;
const MAX_ROUNDS = 6;
const TILEJSON = 'https://tiles.openfreemap.org/planet';

/** Per water body, its rings as flat x, y pairs in tile units (0 to 1 inside the tile). */
export type WaterShapes = Float32Array[][];

export interface TileSource {
  template: string;
  maxZoom: number;
}

export interface TileId {
  z: number;
  x: number;
  y: number;
}

export type ReadTile = (z: number, x: number, y: number, signal?: AbortSignal) => Promise<WaterShapes | null>;

/** No tile of the area could be read (offline, server down): the coast is unchecked. */
export class LandUnavailableError extends Error {
  constructor() {
    super(L('Trait de côte indisponible.', 'Coastline unavailable.'));
    this.name = 'LandUnavailableError';
  }
}

/* ------------------------------------------------------------------ one tile */

/** The water of a tile; empty when it is all land, null when the bytes are not a tile. */
export function decodeWater(bytes: Uint8Array): WaterShapes | null {
  if (bytes.length === 0) return null;
  let layers: VectorTile['layers'];
  try {
    layers = new VectorTile(new PbfReader(bytes)).layers;
  } catch {
    return null;
  }
  if (Object.keys(layers).length === 0) return null;
  const water = layers.water;
  const out: WaterShapes = [];
  for (let i = 0; water && i < water.length; i++) {
    const f = water.feature(i);
    const p = f.properties;
    if (f.type !== 3 || p.class === 'swimming_pool' || p.brunnel === 'tunnel' || p.intermittent === 1) continue;
    out.push(
      f.loadGeometry().map((r) => {
        const flat = new Float32Array(r.length * 2);
        r.forEach((pt, k) => {
          flat[2 * k] = pt.x / f.extent;
          flat[2 * k + 1] = pt.y / f.extent;
        });
        return flat;
      })
    );
  }
  return out;
}

/** Sub-cells per side of a cell: what decides that all of a cell is water. */
const SUB = 4;

/** Where a tile lies in the mask: its north-west cell (negative when the edge of the mask cuts it) and its side, in cells. */
function tilePlace(g: LandGrid, { z, x, y }: TileId): { gx: number; gy: number; n: number } {
  const n = g.world / 2 ** z;
  // The copy of the tile that falls in the grid, across the 180th meridian too
  let gx = x * n - g.x0;
  while (gx + n <= 0) gx += g.world;
  while (gx >= g.w && gx - g.world + n > 0) gx -= g.world;
  return { gx, gy: y * n - g.y0, n };
}

/** Write one tile into the mask, replacing what its cells said. */
export function paintTile(g: LandGrid, z: number, x: number, y: number, shapes: WaterShapes): void {
  const { gx, gy, n } = tilePlace(g, { z, x, y });
  const size = n * SUB;
  const wet = new Uint8Array(size * size);
  for (const rings of shapes) fillRings(wet, size, rings);
  for (let j = Math.max(0, -gy); j < n && gy + j < g.h; j++)
    for (let i = Math.max(0, -gx); i < n && gx + i < g.w; i++) {
      let all = WATER;
      for (let sj = 0; sj < SUB && all === WATER; sj++) {
        const row = (j * SUB + sj) * size + i * SUB;
        for (let si = 0; si < SUB; si++) if (!wet[row + si]) all = LAND;
      }
      g.cells[(gy + j) * g.w + gx + i] = all;
    }
}

/** Even-odd scanline fill of one water body, so that its holes (islands) stay dry. */
function fillRings(wet: Uint8Array, size: number, rings: Float32Array[]): void {
  const crossings: number[][] = Array.from({ length: size }, () => []);
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, k = n - 1; i < n; k = i++) {
      let x0 = r[2 * k] * size;
      let y0 = r[2 * k + 1] * size;
      let x1 = r[2 * i] * size;
      let y1 = r[2 * i + 1] * size;
      if (y0 === y1) continue;
      if (y0 > y1) [x0, y0, x1, y1] = [x1, y1, x0, y0];
      const slope = (x1 - x0) / (y1 - y0);
      // Rows are read at their centre
      for (let row = Math.max(0, Math.ceil(y0 - 0.5)); row < size && row + 0.5 < y1; row++) crossings[row].push(x0 + (row + 0.5 - y0) * slope);
    }
  }
  crossings.forEach((xs, row) => {
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.max(0, Math.ceil(xs[i] - 0.5));
      const to = Math.min(size, Math.ceil(xs[i + 1] - 0.5));
      if (to > from) wet.fill(1, row * size + from, row * size + to);
    }
  });
}

/* ------------------------------------------------------------------ which tiles */

export interface MaskPlan {
  grid: LandGrid;
  tileZoom: number;
  tiles: TileId[];
}

/** What a search may read and hold, when it is only a part of a longer one. */
export interface MaskLimits {
  baseTiles?: number;
  fineTiles?: number;
  cells?: number;
}

/** The area searched for a way, widened as long as none is found. */
const SPREADS = [1, 2.5, 5];
export const WIDEST = SPREADS[SPREADS.length - 1];

/** The waters the mask of a route covers; east may pass 180. */
export function maskBox(points: LatLon[], spread = 1): { west: number; south: number; east: number; north: number } {
  let west = points[0].lon;
  let east = west;
  let lon = west;
  for (const p of points.slice(1)) {
    // Follow the points the short way round, past 180 if need be
    lon += ((((p.lon - lon + 180) % 360) + 360) % 360) - 180;
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  let south = Math.min(...points.map((p) => p.lat));
  let north = Math.max(...points.map((p) => p.lat));
  const cos = Math.max(0.1, Math.cos((((south + north) / 2) * Math.PI) / 180));
  const extent = Math.max(north - south, (east - west) * cos);
  const pad = spread * Math.max(0.12, 0.25 * extent);
  south = Math.max(-85, south - pad);
  north = Math.min(85, north + pad);
  west -= pad / cos;
  east = Math.min(west + 359.9, east + pad / cos);
  return { west, south, east, north };
}

/** The area, cell size and tiles for a route; `spread` widens the area when no way was found in it. */
export function planMask(points: LatLon[], maxZoom: number, spread = 1, limits: MaskLimits = {}): MaskPlan {
  const { baseTiles = MAX_BASE_TILES, cells = MAX_CELLS } = limits;
  const { south, north, west, east } = maskBox(points, spread);
  const span = (world: number) => {
    const x0 = Math.floor(mercX(west, world));
    const y0 = Math.floor(mercY(north, world));
    return { x0, y0, w: Math.ceil(mercX(east, world)) - x0, h: Math.ceil(mercY(south, world)) - y0 };
  };
  let tileZoom = Math.min(MAX_BASE_ZOOM, maxZoom);
  for (; tileZoom > 0; tileZoom--) {
    const s = span(2 ** tileZoom);
    if (s.w * s.h <= baseTiles) break;
  }
  let power = MAX_CELL_POWER;
  for (; power > MIN_CELL_POWER; power--) {
    const s = span(2 ** power);
    if (s.w * s.h <= cells) break;
  }
  const s = span(2 ** tileZoom);
  const n = 2 ** tileZoom;
  const tiles: TileId[] = [];
  for (let y = Math.max(0, s.y0); y < Math.min(n, s.y0 + s.h); y++) for (let x = s.x0; x < s.x0 + Math.min(n, s.w); x++) tiles.push({ z: tileZoom, x: ((x % n) + n) % n, y });
  return { grid: createGrid({ south, west, north, east }, 2 ** power), tileZoom, tiles };
}

/** Tiles a path crosses at a zoom, with those its margin touches. */
export function tilesAlong(path: LatLon[], z: number, marginKm: number): TileId[] {
  const n = 2 ** z;
  const out = new Map<number, TileId>();
  const tileKm = (40030 * Math.cos((path[0].lat * Math.PI) / 180)) / n;
  const step = Math.min(tileKm / 4, marginKm);
  for (const p of samplePolyline(path, step)) {
    // Half a step more than the margin: a corner clipped between two samples counts too
    const m = (marginKm + step / 2) / ((40030 * Math.cos((p.lat * Math.PI) / 180)) / n);
    const x = mercX(p.lon, n);
    const y = mercY(p.lat, n);
    // A wide margin spans several tiles: the offsets are never more than a tile apart
    const k = Math.max(1, Math.ceil(m));
    const around = Array.from({ length: 2 * k + 1 }, (_, i) => (m * (i - k)) / k);
    for (const dx of around)
      for (const dy of around) {
        const tx = ((Math.floor(x + dx) % n) + n) % n;
        const ty = Math.min(n - 1, Math.max(0, Math.floor(y + dy)));
        out.set(ty * n + tx, { z, x: tx, y: ty });
      }
  }
  return [...out.values()];
}

/* ------------------------------------------------------------------ reading tiles */

const CACHE_TILES = 400;
const cache = new Map<string, WaterShapes>();

/** Reads and decodes a tile, twice if need be; null when it cannot be had. Decoded tiles are kept for the session. */
export function tileReader(source: TileSource): ReadTile {
  return async (z, x, y, signal) => {
    const url = source.template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    const held = cache.get(url);
    if (held) return held;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(url, { signal: withTimeout(signal, TILE_TIMEOUT_MS) });
        const shapes = r.ok ? decodeWater(new Uint8Array(await r.arrayBuffer())) : null;
        if (shapes) {
          cache.set(url, shapes);
          if (cache.size > CACHE_TILES) cache.delete(cache.keys().next().value!);
          return shapes;
        }
      } catch {
        signal?.throwIfAborted();
      }
    }
    return null;
  };
}

/** Where the tiles are: the map's own vector source when it is loaded (its copy works offline), else the TileJSON. */
export async function findTileSource(map: { getSource(id: string): unknown; getStyle(): { sources: Record<string, { type: string }> } } | null, signal?: AbortSignal): Promise<TileSource> {
  try {
    const id = map && Object.entries(map.getStyle().sources).find(([, s]) => s.type === 'vector')?.[0];
    const src = id ? (map!.getSource(id) as { tiles?: string[]; maxzoom?: number } | undefined) : undefined;
    if (src?.tiles?.[0]) return { template: src.tiles[0], maxZoom: src.maxzoom ?? 14 };
  } catch {
    // the style is being replaced: ask the server
  }
  try {
    const r = await fetch(TILEJSON, { signal: withTimeout(signal, TILE_TIMEOUT_MS) });
    const j = (await r.json()) as { tiles?: string[]; maxzoom?: number };
    if (r.ok && j.tiles?.[0]) return { template: j.tiles[0], maxZoom: j.maxzoom ?? 14 };
  } catch {
    signal?.throwIfAborted();
  }
  throw new LandUnavailableError();
}

export async function inParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    })
  );
}

/* ------------------------------------------------------------------ the route */

export interface WaterRouteOptions {
  readTile?: ReadTile;
  /** Distance to keep from the coast where there is room, km. */
  marginKm?: number;
  /** Ground of charted dangers to keep off where there is another way. */
  zones?: readonly KeepOut[];
  limits?: MaskLimits;
  /** Give up on a way longer than this, km, before its fine tiles are read: another search takes over. */
  farKm?: number;
  signal?: AbortSignal;
}

export interface WaterRouteOk extends WaterPathOk {
  grid: LandGrid;
  /** Side of a mask cell, km. */
  cellKm: number;
  /** Zoom of the finest tiles read along the path. */
  fineZoom: number;
  /** Read the fine tiles along another path (the optimised one); true when that revealed new land. */
  check: (path: LatLon[]) => Promise<boolean>;
  /** Whether the coast along a path is known: no missing tile, coarse or fine. */
  checked: (path: LatLon[]) => boolean;
  /** Distance from the coast asked for, km. */
  marginKm: number;
  /** Where a path comes closer to the coast than that. */
  reduced: (path: LatLon[]) => Reduced[];
  /** Path recomputed on the mask as it now is. */
  again: () => Promise<WaterRoute>;
}

/** There is a way, longer than `farKm`. */
export interface WaterTooFar {
  ok: false;
  reason: 'far';
}
export type WaterRoute = WaterRouteOk | WaterPathFail;

/**
 * The user's points joined by water. Throws LandUnavailableError when no tile can be read, an
 * AbortError when aborted.
 */
export async function routeByWater(points: LatLon[], source: TileSource, opts: WaterRouteOptions & { farKm: number }): Promise<WaterRoute | WaterTooFar>;
export async function routeByWater(points: LatLon[], source: TileSource, opts?: WaterRouteOptions & { farKm?: undefined }): Promise<WaterRoute>;
export async function routeByWater(points: LatLon[], source: TileSource, opts: WaterRouteOptions = {}): Promise<WaterRoute | WaterTooFar> {
  let result: WaterRoute | WaterTooFar | null = null;
  for (const spread of SPREADS) {
    result = await routeInArea(points, source, planMask(points, source.maxZoom, spread, opts.limits), opts);
    if (result.ok || result.reason !== 'no-way') break;
  }
  return result!;
}

async function routeInArea(points: LatLon[], source: TileSource, plan: MaskPlan, opts: WaterRouteOptions): Promise<WaterRoute | WaterTooFar> {
  const { signal } = opts;
  const readTile = opts.readTile ?? tileReader(source);
  const { grid } = plan;
  signal?.throwIfAborted();
  let read = 0;
  await inParallel(plan.tiles, async (t) => {
    const shapes = await readTile(t.z, t.x, t.y, signal);
    signal?.throwIfAborted();
    if (!shapes) return;
    read++;
    paintTile(grid, t.z, t.x, t.y, shapes);
  });
  if (read === 0) throw new LandUnavailableError();

  const km = cellKm(grid, points[0].lat);
  const marginKm = opts.marginKm ?? COAST_MARGIN_KM;
  const follow = { marginKm, maxSnapKm: Math.max(MAX_SNAP_KM, 8 * km), zones: opts.zones };
  const maxFine = opts.limits?.fineTiles ?? MAX_FINE_TILES;
  let fineZoom = 0;
  const seen = new Map<string, boolean>();
  const tile = async (t: TileId): Promise<boolean> => {
    const shapes = await readTile(t.z, t.x, t.y, signal);
    signal?.throwIfAborted();
    seen.set(`${t.x}/${t.y}`, shapes !== null);
    if (!shapes) return false;
    const before = landCells(grid, t);
    paintTile(grid, t.z, t.x, t.y, shapes);
    return landCells(grid, t).some((v, i) => v === LAND && before[i] !== LAND);
  };
  /** Finer tiles along a path, and around those that show new land; true when some did. */
  const check = async (path: LatLon[]): Promise<boolean> => {
    if (!fineZoom) {
      // A cell must not be larger than a tile, and the number of tiles stays bounded
      fineZoom = Math.min(source.maxZoom, Math.log2(grid.world));
      while (fineZoom > plan.tileZoom && tilesAlong(path, fineZoom, marginKm).length > maxFine) fineZoom--;
    }
    if (fineZoom <= plan.tileZoom) return false;
    let found = false;
    let budget = maxFine;
    let todo = tilesAlong(path, fineZoom, marginKm);
    while (todo.length) {
      const next: TileId[] = [];
      await inParallel(todo.filter((t) => !seen.has(`${t.x}/${t.y}`)), async (t) => {
        if (!(await tile(t))) return;
        found = true;
        // A whole island at once, rather than a tile of it each time the path is recomputed
        const n = 2 ** t.z;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) next.push({ z: t.z, x: (t.x + dx + n) % n, y: Math.min(n - 1, Math.max(0, t.y + dy)) });
      });
      todo = [...new Map(next.filter((t) => !seen.has(`${t.x}/${t.y}`)).map((t) => [`${t.x}/${t.y}`, t])).values()].slice(0, budget);
      budget -= todo.length;
    }
    return found;
  };
  /** Whether the coast along a path is known, fine tiles included. */
  const checked = (path: LatLon[]) => pathClear(grid, cellsWhere(grid, (s) => s !== UNKNOWN), path) && (fineZoom <= plan.tileZoom || tilesAlong(path, fineZoom, marginKm).every((t) => seen.get(`${t.x}/${t.y}`)));

  const solve = async (): Promise<WaterRoute> => {
    for (let round = 1; ; round++) {
      const r = followWater(grid, points, follow);
      if (!r.ok) return r;
      const changed = await check(r.path);
      if (changed && round < MAX_ROUNDS) continue;
      // Out of rounds with land still turning up: one last path, which `checked` then judges
      const last = changed ? followWater(grid, points, follow) : r;
      if (!last.ok) return last;
      return { ...last, unknown: last.unknown || !checked(last.path), grid, cellKm: km, fineZoom: Math.max(fineZoom, plan.tileZoom), check, checked, marginKm, reduced: (path) => reducedStretches(grid, path, marginKm), again: solve };
    }
  };
  if (opts.farKm !== undefined) {
    const first = followWater(grid, points, follow);
    if (first.ok && pathLength(first.path) >= opts.farKm) return { ok: false, reason: 'far' };
  }
  return solve();
}

/** The mask under a tile, copied. */
function landCells(g: LandGrid, t: TileId): Uint8Array {
  const { gx, gy, n } = tilePlace(g, t);
  const out = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (gy + j >= 0 && gy + j < g.h && gx + i >= 0 && gx + i < g.w) out[j * n + i] = g.cells[(gy + j) * g.w + gx + i];
  return out;
}
