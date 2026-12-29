/**
 * The way by water of a long route: round the continents on a coarse mask of the world, then the
 * fine search of land-tiles.ts at each place touched. Read from the basemap's own tiles, few of them:
 * the world once at the lowest zoom, finer ones along the way found until they change nothing, and
 * those round each port.
 */
import { haversine, KM_PER_NM, pathLength, samplePolyline, type LatLon } from '../geo';
import type { Reduced } from './clearance';
import type { KeepOut } from './keep-out';
import { cellIndex, cellsWhere, createGrid, distanceField, LAND, mercX, mercY, pointOf, segmentClear, WATER, type LandGrid } from './land-grid';
import { inParallel, LandUnavailableError, paintTile, routeByWater, tileReader, tilesAlong, type MaskLimits, type ReadTile, type TileId, type TileSource, type WaterShapes } from './land-tiles';
import { OCEAN_WORLD, OceanSearch, oceanGrid, type OceanStretch, type Seeds } from './ocean-search';
import type { Snap, WaterPathFail, WaterPoint } from './water-path';

/** From this length on, in a straight line through its points, a route is planned as an ocean crossing, NM. */
export const OCEAN_NM = 1000;
/** Each place asked costs a look at its shores: with more of them the ordinary search serves. */
const MAX_PLACES = 8;

/** Whether the search across the oceans can take these places. */
export const oceanCan = (points: readonly LatLon[]): boolean => points.length > 1 && points.length <= MAX_PLACES && points.every((p) => p.lat < 70 && p.lat > -57);

/** Whether a route is long enough to be planned as an ocean crossing, whatever the land between its points. */
export const isOcean = (points: readonly LatLon[]): boolean => oceanCan(points) && pathLength(points as LatLon[]) >= OCEAN_NM * KM_PER_NM;

const BASE_ZOOM = 1;
/** Coastline true to a kilometre or so, small islands included. */
const WAY_ZOOM = 6;
const MAX_WAY_TILES = 120;
const WAY_MARGIN_KM = 30;
const MAX_ROUNDS = 8;
/** Cells round the world where the tiles along the way are read: about 2 km. */
const DETAIL = 2 ** 14;
/** Round a port: how far its waters are looked at, and again, wider then closer, when no open sea is found. */
const REACHES = [
  { km: 130, world: 2 ** 16, tiles: 16 },
  { km: 420, world: 2 ** 15, tiles: 24 },
  // An archipelago, whose channels the two before took for land
  { km: 110, world: 2 ** 17, tiles: 40 }
];
/** The fine search takes over this near a port. */
const PORT_KM = 45;
const PORT_LIMITS: MaskLimits = { baseTiles: 30, fineTiles: 40, cells: 1_500_000 };

export type OceanStage = 'way' | 'ports';

export interface OceanOptions {
  readTile?: ReadTile;
  marginKm: number;
  zones?: readonly KeepOut[];
  signal?: AbortSignal;
  onStage?: (stage: OceanStage) => void;
}

export interface OceanRoute {
  ok: true;
  path: WaterPoint[];
  snaps: Snap[];
  unknown: boolean;
  /** The user's straight legs that touch land. */
  crossed: number[];
  zoneLegs: number[];
  reduced: Reduced[];
  /** Canals and straits taken, in order (ids of ocean-passages.ts). */
  passages: string[];
  cellKm: number;
  fineZoom: number;
}

/** The world as the lowest zoom draws it: read once, each route starts from a copy. */
let world: LandGrid | null = null;
export const forgetWorld = (): void => {
  world = null;
};

const keyOf = (t: TileId) => `${t.z}/${t.x}/${t.y}`;

class Charts {
  readonly grid: LandGrid;
  readonly search: OceanSearch;
  private seen = new Map<string, boolean>();

  constructor(base: LandGrid, private read: ReadTile, private signal?: AbortSignal) {
    this.grid = { ...base, cells: base.cells.slice() };
    this.search = new OceanSearch(this.grid);
  }

  /** Read these tiles into the mask of the world; `also` gets each of them too. True when the mask changed. */
  async take(tiles: TileId[], also?: (t: TileId, shapes: WaterShapes) => void): Promise<boolean> {
    let changed = false;
    await inParallel(tiles, async (t) => {
      const shapes = await this.read(t.z, t.x, t.y, this.signal);
      this.signal?.throwIfAborted();
      this.seen.set(keyOf(t), shapes !== null);
      if (!shapes) return;
      also?.(t, shapes);
      if (this.paint(t, shapes)) changed = true;
    });
    return changed;
  }
  asked = (t: TileId): boolean => this.seen.has(keyOf(t));
  known = (t: TileId): boolean => this.seen.get(keyOf(t)) === true;

  /** A cell of the world is land as soon as a finer one of the tile is. */
  private paint(t: TileId, shapes: WaterShapes): boolean {
    const n = DETAIL / 2 ** t.z;
    const block = DETAIL / OCEAN_WORLD;
    const fine: LandGrid = { world: DETAIL, x0: t.x * n, y0: t.y * n, w: n, h: n, cells: new Uint8Array(n * n) };
    paintTile(fine, t.z, t.x, t.y, shapes);
    let changed = false;
    const g = this.grid;
    for (let j = 0; j < n; j += block)
      for (let i = 0; i < n; i += block) {
        let v = WATER;
        for (let b = 0; b < block && v === WATER; b++) for (let a = 0; a < block; a++) if (fine.cells[(j + b) * n + i + a] === LAND) v = LAND;
        const c = ((fine.y0 + j) / block - g.y0) * g.w + (fine.x0 + i) / block;
        if (c < 0 || c >= g.cells.length || g.cells[c] === v) continue;
        g.cells[c] = v;
        changed = true;
      }
    return changed;
  }
}

/** The tiles of an area at the finest zoom that needs no more than `most` of them. */
function tilesIn(b: { south: number; west: number; north: number; east: number }, most: number): TileId[] {
  for (let z = 9; ; z--) {
    const n = 2 ** z;
    const [x0, x1] = [Math.floor(mercX(b.west, n)), Math.floor(mercX(b.east, n))];
    const [y0, y1] = [Math.max(0, Math.floor(mercY(b.north, n))), Math.min(n - 1, Math.floor(mercY(b.south, n)))];
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > most && z > 5) continue;
    const out: TileId[] = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) out.push({ z, x: ((x % n) + n) % n, y });
    return out;
  }
}

/** The cells of the world a port opens on, by the water really between them. */
async function seedsOf(charts: Charts, port: LatLon): Promise<Seeds> {
  for (const reach of REACHES) {
    const dLat = reach.km / 111;
    const dLon = dLat / Math.cos((port.lat * Math.PI) / 180);
    const box = { south: port.lat - dLat, north: port.lat + dLat, west: port.lon - dLon, east: port.lon + dLon };
    const g = createGrid(box, reach.world);
    await charts.take(tilesIn(box, reach.tiles), (t, shapes) => paintTile(g, t.z, t.x, t.y, shapes));
    charts.search.refresh();
    const seeds = seedsIn(charts, g, port);
    if (seeds.size) return seeds;
  }
  return new Map();
}

function seedsIn(charts: Charts, g: LandGrid, port: LatLon): Seeds {
  const water = cellsWhere(g, (s) => s === WATER);
  const { grid, search } = charts;
  const block = g.world / OCEAN_WORLD;
  const inside: { cell: number; at: LatLon }[] = [];
  for (let y = Math.max(grid.y0, Math.ceil(g.y0 / block)); (y + 1) * block <= g.y0 + g.h && y < grid.y0 + grid.h; y++)
    for (let x = Math.ceil(g.x0 / block); (x + 1) * block <= g.x0 + g.w; x++) {
      const col = ((x % OCEAN_WORLD) + OCEAN_WORLD) % OCEAN_WORLD;
      const cell = (y - grid.y0) * OCEAN_WORLD + col;
      if (search.open(cell)) inside.push({ cell, at: pointOf(grid, col + 0.5, y - grid.y0 + 0.5) });
    }
  // A quay is on land: the waters near it are tried, the nearest first, until one leads out
  const px = mercX(port.lon, g.world) - g.x0;
  const py = mercY(port.lat, g.world) - g.y0;
  const r = 24;
  const near: { c: number; d: number }[] = [];
  for (let y = Math.max(0, Math.floor(py) - r); y <= Math.min(g.h - 1, Math.floor(py) + r); y++)
    for (let x = Math.max(0, Math.floor(px) - r); x <= Math.min(g.w - 1, Math.floor(px) + r); x++) if (water[y * g.w + x]) near.push({ c: y * g.w + x, d: Math.hypot(x + 0.5 - px, y + 0.5 - py) });
  near.sort((a, b) => a.d - b.d);
  const tried = new Uint8Array(g.cells.length);
  let tries = 0;
  for (const { c } of near) {
    if (tried[c]) continue;
    if (++tries > 8) break;
    const field = distanceField(g, water, pointOf(g, (c % g.w) + 0.5, Math.floor(c / g.w) + 0.5));
    const seeds: Seeds = new Map();
    for (const { cell, at } of inside) {
      const i = cellIndex(g, at);
      if (i >= 0 && Number.isFinite(field[i])) seeds.set(cell, field[i]);
    }
    if (seeds.size) return seeds;
    for (let i = 0; i < field.length; i++) if (Number.isFinite(field[i])) tried[i] = 1;
  }
  return new Map();
}

/** What is left of a line once `km` away from the port it leaves. */
function beyond(line: LatLon[], port: LatLon, km: number): LatLon[] {
  const p = samplePolyline(line, 5).find((x) => haversine(x, port) >= km);
  if (!p) return line.slice(-1);
  let sum = 0;
  let i = 1;
  while (i < line.length && sum + haversine(line[i - 1], line[i]) <= p.distKm) {
    sum += haversine(line[i - 1], line[i]);
    i++;
  }
  return [{ lat: p.lat, lon: p.lon }, ...line.slice(i)];
}

async function readWorld(read: ReadTile, signal?: AbortSignal): Promise<LandGrid> {
  if (world) return world;
  const grid = oceanGrid();
  const n = 2 ** BASE_ZOOM;
  const tiles = Array.from({ length: n * n }, (_, i): TileId => ({ z: BASE_ZOOM, x: i % n, y: Math.floor(i / n) }));
  await inParallel(tiles, async (t) => {
    const shapes = await read(t.z, t.x, t.y, signal);
    signal?.throwIfAborted();
    // Part of the world missing would send the route the wrong way round
    if (!shapes) throw new LandUnavailableError();
    paintTile(grid, t.z, t.x, t.y, shapes);
  });
  return (world = grid);
}

/** The way from sea to sea through the places, finer tiles read along it until they change nothing. */
async function findWay(charts: Charts, points: LatLon[], seeds: Seeds[], signal?: AbortSignal): Promise<{ legs: OceanStretch[][]; known: boolean } | WaterPathFail> {
  let legs: OceanStretch[][] = [];
  let budget = MAX_WAY_TILES;
  let settled = false;
  const lines = () => legs.flat().filter((s) => !s.passage && s.points.length > 1);
  for (let round = 0; round < MAX_ROUNDS && !settled; round++) {
    legs = [];
    for (let k = 1; k < points.length; k++) {
      const found = charts.search.find(seeds[k - 1], seeds[k], points[k]);
      if (!found) return { ok: false, reason: 'no-way', index: k };
      legs.push(found);
    }
    signal?.throwIfAborted();
    const wanted = new Map(lines().flatMap((s) => tilesAlong(s.points, WAY_ZOOM, WAY_MARGIN_KM).filter((t) => !charts.asked(t)).map((t) => [keyOf(t), t] as const)));
    const next = [...wanted.values()].slice(0, budget);
    budget -= next.length;
    settled = wanted.size === 0;
    if (!next.length) break;
    // Nothing new on them: the way stands
    if (!(await charts.take(next))) settled = wanted.size === next.length;
    else charts.search.refresh();
  }
  return { legs, known: settled && lines().every((s) => tilesAlong(s.points, WAY_ZOOM, 1).every(charts.known)) };
}

/** Throws LandUnavailableError when the world cannot be read, an AbortError when aborted. */
export async function oceanRoute(points: LatLon[], source: TileSource, opts: OceanOptions): Promise<OceanRoute | WaterPathFail> {
  const read = opts.readTile ?? tileReader(source);
  const { signal } = opts;
  opts.onStage?.('way');
  const charts = new Charts(await readWorld(read, signal), read, signal);
  const seeds = await Promise.all(points.map((p) => seedsOf(charts, p)));
  charts.search.refresh();
  const shut = seeds.findIndex((s) => s.size === 0);
  if (shut >= 0) return { ok: false, reason: 'no-way', index: Math.max(1, shut) };
  const way = await findWay(charts, points, seeds, signal);
  if ('ok' in way) return way;
  const { legs } = way;

  opts.onStage?.('ports');
  // At each place, the fine search between the open water on either side of it
  const open = legs.map((leg) => leg.map((s) => ({ ...s, points: s.points.slice() })));
  const ends = points.map((p, k) => {
    const list: LatLon[] = [p];
    const before = open[k - 1]?.at(-1);
    if (before) {
      if (!before.passage) before.points = beyond(before.points.slice().reverse(), p, PORT_KM).reverse();
      list.unshift(before.points[before.points.length - 1]);
    }
    const after = open[k]?.[0];
    if (after) {
      if (!after.passage) after.points = beyond(after.points, p, PORT_KM);
      list.push(after.points[0]);
    }
    return { list, at: before ? 1 : 0 };
  });
  const fine = await Promise.all(
    ends.map(async ({ list }) => {
      const ask = (limits?: MaskLimits) => routeByWater(list, source, { readTile: opts.readTile, marginKm: opts.marginKm, zones: opts.zones, limits, signal });
      const r = await ask(PORT_LIMITS);
      // Narrow channels may need all the detail there is
      return r.ok || r.reason === 'inland' ? r : ask();
    })
  );
  signal?.throwIfAborted();
  const failed = fine.findIndex((r) => !r.ok);
  if (failed >= 0) {
    const { reason } = fine[failed] as WaterPathFail;
    return { ok: false, reason, index: reason === 'inland' ? failed : Math.max(1, failed) };
  }

  const path: WaterPoint[] = [];
  const snaps: Snap[] = [];
  const reduced: Reduced[] = [];
  const zoneLegs = new Set<number>();
  let unknown = !way.known;
  let cell = 0;
  let fineZoom = 14;
  let km = 0;
  const add = (p: LatLon, user?: number) => {
    const last = path[path.length - 1];
    const step = last ? haversine(last, p) : 0;
    if (last && user === undefined && step < 0.01) return;
    km += step;
    path.push({ lat: p.lat, lon: p.lon, ...(user === undefined ? {} : { user }) });
  };
  fine.forEach((r, k) => {
    if (!r.ok) return;
    const { at } = ends[k];
    add(r.path[0], r.path[0].user === at ? k : undefined);
    const from = km;
    for (const p of r.path.slice(1)) add(p, p.user === at ? k : undefined);
    for (const c of r.reduced(r.path)) reduced.push({ ...c, fromKm: from + c.fromKm, toKm: from + c.toKm });
    for (const s of r.snaps) if (s.index === at) snaps.push({ ...s, index: k });
    for (const z of r.zoneLegs) zoneLegs.add(Math.max(0, Math.min(points.length - 2, k - at + z)));
    unknown ||= r.unknown;
    cell = Math.max(cell, r.cellKm);
    fineZoom = Math.min(fineZoom, r.fineZoom);
    for (const s of open[k] ?? []) for (const p of s.points) add(p);
  });
  const dry = cellsWhere(charts.grid, (s) => s !== LAND);
  const crossed = points.slice(1).flatMap((p, k) => (segmentClear(charts.grid, dry, points[k], p) ? [] : [k]));
  return { ok: true, path, snaps, unknown, crossed, zoneLegs: [...zoneLegs], reduced, passages: legs.flat().flatMap((s) => (s.passage ? [s.passage.id] : [])), cellKm: cell, fineZoom };
}
