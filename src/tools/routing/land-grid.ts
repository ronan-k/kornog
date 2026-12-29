/**
 * The land mask as a grid: Web Mercator cells marked water, land or unknown, with the questions
 * routing asks of it. Is a leg clear of land? How far is the destination by water? Which way does
 * that water lead? Plain data and pure functions, so the same grid serves the page and the worker.
 */
import { bearing, destination, haversine, type LatLon } from '../geo';

export const WATER = 0;
export const LAND = 1;
/** No tile could be read there: neither clear nor blocked, and the user must be told. */
export const UNKNOWN = 2;

const EARTH_KM = 40030.23;
/** Up to this length a leg is straight on the map; a longer one is checked along its great circle, in such chunks. */
export const STRAIGHT_KM = 10;

export interface LandGrid {
  /** Cells round the whole world at this resolution (a power of two). */
  world: number;
  /** World cell of the north-west corner; x may run past the 180th meridian. */
  x0: number;
  y0: number;
  w: number;
  h: number;
  /** Row by row from the north: WATER, LAND or UNKNOWN. */
  cells: Uint8Array;
}

export interface Bbox {
  south: number;
  west: number;
  north: number;
  /** May exceed 180 when the area crosses the antimeridian. */
  east: number;
}

export const mercX = (lon: number, world: number) => ((lon + 180) / 360) * world;
export const mercY = (lat: number, world: number) => {
  const s = Math.sin((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world;
};

export function createGrid(b: Bbox, world: number): LandGrid {
  const x0 = Math.floor(mercX(b.west, world));
  const y0 = Math.max(0, Math.floor(mercY(b.north, world)));
  const w = Math.min(world, Math.ceil(mercX(b.east, world)) - x0);
  const h = Math.min(world, Math.ceil(mercY(b.south, world))) - y0;
  return { world, x0, y0, w, h, cells: new Uint8Array(w * h).fill(UNKNOWN) };
}

/** Position in the grid, in cells (fractional); outside 0..w or 0..h when the grid does not cover it. */
export function gridXY(g: LandGrid, p: LatLon): { x: number; y: number } {
  let x = mercX(p.lon, g.world) - g.x0;
  // The copy of the meridian nearest the grid
  x -= Math.round((x - g.w / 2) / g.world) * g.world;
  return { x, y: mercY(p.lat, g.world) - g.y0 };
}

export function pointOf(g: LandGrid, x: number, y: number): LatLon {
  const lon = ((x + g.x0) / g.world) * 360 - 180;
  const n = Math.PI * (1 - (2 * (y + g.y0)) / g.world);
  return { lat: (Math.atan(Math.sinh(n)) * 180) / Math.PI, lon: ((((lon + 180) % 360) + 360) % 360) - 180 };
}

/** Index of the cell under a point, -1 outside. */
export function cellIndex(g: LandGrid, p: LatLon): number {
  const { x, y } = gridXY(g, p);
  const i = Math.floor(x);
  const j = Math.floor(y);
  return i >= 0 && j >= 0 && i < g.w && j < g.h ? j * g.w + i : -1;
}

export function stateAt(g: LandGrid, p: LatLon): number {
  const i = cellIndex(g, p);
  return i < 0 ? UNKNOWN : g.cells[i];
}

/** Side of a cell on the ground, km. */
export const cellKm = (g: LandGrid, lat: number) => (EARTH_KM * Math.cos((lat * Math.PI) / 180)) / g.world;

/** Every cell the straight line crosses is asked, so nothing is thin enough to slip between two samples. */
function lineClear(g: LandGrid, ok: Uint8Array, ax: number, ay: number, bx: number, by: number): boolean {
  let i = Math.floor(ax);
  let j = Math.floor(ay);
  const dx = bx - ax;
  const dy = by - ay;
  const si = dx > 0 ? 1 : -1;
  const sj = dy > 0 ? 1 : -1;
  const stepX = dx === 0 ? Infinity : Math.abs(1 / dx);
  const stepY = dy === 0 ? Infinity : Math.abs(1 / dy);
  let tx = dx === 0 ? Infinity : (dx > 0 ? i + 1 - ax : ax - i) * stepX;
  let ty = dy === 0 ? Infinity : (dy > 0 ? j + 1 - ay : ay - j) * stepY;
  for (let n = Math.abs(Math.floor(bx) - i) + Math.abs(Math.floor(by) - j); ; n--) {
    if (i < 0 || j < 0 || i >= g.w || j >= g.h || !ok[j * g.w + i]) return false;
    if (n <= 0) return true;
    if (tx < ty) {
      tx += stepX;
      i += si;
    } else {
      ty += stepY;
      j += sj;
    }
  }
}

/** True when the great circle from a to b stays on cells where `ok` is set (and inside the grid). */
export function segmentClear(g: LandGrid, ok: Uint8Array, a: LatLon, b: LatLon): boolean {
  const km = haversine(a, b);
  const n = Math.max(1, Math.ceil(km / STRAIGHT_KM));
  const brg = n > 1 ? bearing(a, b) : 0;
  let p = gridXY(g, a);
  for (let k = 1; k <= n; k++) {
    const q = gridXY(g, k === n ? b : destination(a, brg, (km * k) / n));
    if (!lineClear(g, ok, p.x, p.y, q.x, q.y)) return false;
    p = q;
  }
  return true;
}

/** The point a share (0 to 1) of the way along a leg that is straight on the map. */
export function between(g: LandGrid, a: LatLon, b: LatLon, share: number): LatLon {
  const p = gridXY(g, a);
  const q = gridXY(g, b);
  return pointOf(g, p.x + (q.x - p.x) * share, p.y + (q.y - p.y) * share);
}

export const pathClear = (g: LandGrid, ok: Uint8Array, path: LatLon[]) => path.every((p, i) => i === 0 || segmentClear(g, ok, path[i - 1], p));

/* ------------------------------------------------------------------ distance by water */

const DX = [1, -1, 0, 0, 1, 1, -1, -1];
const DY = [0, 0, 1, -1, 1, -1, 1, -1];

/** 1 where `keep` accepts the cell's state. */
export function cellsWhere(g: LandGrid, keep: (state: number) => boolean): Uint8Array {
  const take = [keep(WATER), keep(LAND), keep(UNKNOWN)].map(Number);
  const out = new Uint8Array(g.cells.length);
  for (let i = 0; i < out.length; i++) out[i] = take[g.cells[i]];
  return out;
}

/** Bits of the directions open from a cell; a diagonal needs both cells beside it, so it never cuts a corner of land. */
function exits(g: LandGrid, ok: Uint8Array, c: number): number {
  const { w } = g;
  const x = c % w;
  const e = x < w - 1 && ok[c + 1];
  const o = x > 0 && ok[c - 1];
  const s = c + w < ok.length && ok[c + w];
  const n = c >= w && ok[c - w];
  let bits = (e ? 1 : 0) | (o ? 2 : 0) | (s ? 4 : 0) | (n ? 8 : 0);
  if (e && s && ok[c + w + 1]) bits |= 16;
  if (e && n && ok[c - w + 1]) bits |= 32;
  if (o && s && ok[c + w - 1]) bits |= 64;
  if (o && n && ok[c - w - 1]) bits |= 128;
  return bits;
}

export interface FieldOptions {
  /** Makes cells dearer, from 1 to `maxWeight` times. */
  weight?: (cell: number) => number;
  maxWeight?: number;
  /** Stop once the distance of this cell is known. */
  until?: number;
}

/**
 * Distance to `target` by water for every cell, km (Infinity where water does not lead). Dijkstra
 * with buckets no wider than the shortest step, which settles cells in the right order without a heap.
 */
export function distanceField(g: LandGrid, ok: Uint8Array, target: LatLon, opts: FieldOptions = {}): Float32Array {
  const field = new Float32Array(g.w * g.h).fill(Infinity);
  const t = cellIndex(g, target);
  if (t < 0 || !ok[t]) return field;
  const rowKm = Float64Array.from({ length: g.h }, (_, y) => cellKm(g, pointOf(g, 0, y + 0.5).lat));
  const width = Math.min(rowKm[0], rowKm[g.h - 1]);
  const longest = rowKm.reduce((m, v) => Math.max(m, v), 0) * Math.SQRT2 * (opts.maxWeight ?? 1);
  const buckets: number[][] = Array.from({ length: Math.ceil(longest / width) + 2 }, () => []);
  field[t] = 0;
  buckets[0].push(t);
  let waiting = 1;
  const { w } = g;
  const cells = ok.length;
  const ring = buckets.length;
  let b = 0;
  const reach = (n: number, km: number) => {
    const nd = Math.fround(km);
    if (nd >= field[n]) return;
    field[n] = nd;
    buckets[Math.max(b + 1, Math.floor(nd / width)) % ring].push(n);
    waiting++;
  };
  for (; waiting > 0; b++) {
    const list = buckets[b % ring];
    buckets[b % ring] = [];
    waiting -= list.length;
    for (const c of list) {
      const d = field[c];
      // Reached again more cheaply since it was queued: already done
      if (Math.floor(d / width) < b - 1) continue;
      if (c === opts.until) return field;
      const row = (c / w) | 0;
      const x = c - row * w;
      const step = rowKm[row] * (opts.weight ? opts.weight(c) : 1);
      const slant = step * Math.SQRT2;
      // The moves of `exits`, in the same order, written out: this runs for millions of cells
      const e = x < w - 1 && ok[c + 1] === 1;
      const o = x > 0 && ok[c - 1] === 1;
      const s = c + w < cells && ok[c + w] === 1;
      const n = c >= w && ok[c - w] === 1;
      if (e) reach(c + 1, d + step);
      if (o) reach(c - 1, d + step);
      if (s) reach(c + w, d + step);
      if (n) reach(c - w, d + step);
      if (e && s && ok[c + w + 1]) reach(c + w + 1, d + slant);
      if (e && n && ok[c - w + 1]) reach(c - w + 1, d + slant);
      if (o && s && ok[c + w - 1]) reach(c + w - 1, d + slant);
      if (o && n && ok[c - w - 1]) reach(c - w - 1, d + slant);
    }
  }
  return field;
}

/**
 * Whether water leads from one cell to another. Sides are enough: a diagonal move needs both cells
 * beside it, so it never leads where they do not.
 */
export function connected(g: LandGrid, ok: Uint8Array, from: number, to: number): boolean {
  if (from < 0 || to < 0 || !ok[from] || !ok[to]) return false;
  const { w } = g;
  const met = new Uint8Array(ok.length);
  const stack = [from];
  met[from] = 1;
  const visit = (n: number) => {
    if (ok[n] && !met[n]) {
      met[n] = 1;
      stack.push(n);
    }
  };
  while (stack.length && !met[to]) {
    const c = stack.pop()!;
    const x = c % w;
    if (x > 0) visit(c - 1);
    if (x < w - 1) visit(c + 1);
    if (c >= w) visit(c - w);
    if (c + w < ok.length) visit(c + w);
  }
  return met[to] === 1;
}

/** Distance by water from a point, km; null where the field has no answer. */
export function fieldAt(g: LandGrid, field: Float32Array, p: LatLon): number | null {
  const c = cellIndex(g, p);
  return c >= 0 && Number.isFinite(field[c]) ? field[c] : null;
}

/**
 * The same distance freed from the grid. The field counts moves along rows, columns and diagonals, up to
 * 8 % more than the straight line between them, and more on some bearings than on others: two places as
 * far from the destination would not rank alike. The straight distance is taken instead, lengthened by
 * what the way round land really adds.
 */
export function waterKm(g: LandGrid, field: Float32Array, p: LatLon, target: LatLon): number | null {
  const byCells = fieldAt(g, field, p);
  if (byCells === null) return null;
  const straight = haversine(p, target);
  const [a, b] = [cellIndex(g, p), cellIndex(g, target)];
  const dx = Math.abs((a % g.w) - (b % g.w));
  const dy = Math.abs(Math.floor(a / g.w) - Math.floor(b / g.w));
  const open = (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy)) * cellKm(g, (p.lat + target.lat) / 2);
  return open > 0 ? straight * Math.max(1, byCells / open) : straight;
}

/**
 * The next cell on the way down the field, -1 at the bottom. With the `weight` the field was built
 * with, the cell the shortest way really goes through; without, the lowest neighbour, which is the
 * same thing when every cell costs the same.
 */
export function downhill(g: LandGrid, ok: Uint8Array, field: Float32Array, c: number, weight?: (cell: number) => number): number {
  let best = -1;
  let d = weight ? Infinity : field[c];
  const open = exits(g, ok, c);
  for (let k = 0; k < 8; k++) {
    if (!(open & (1 << k))) continue;
    const n = c + DY[k] * g.w + DX[k];
    if (!(field[n] < field[c])) continue;
    // What leaving through that cell costs, as the field counted it
    const through = weight ? field[n] + cellKm(g, pointOf(g, 0, Math.floor(n / g.w) + 0.5).lat) * (k < 4 ? 1 : Math.SQRT2) * weight(n) : field[n];
    if (through < d) {
      d = through;
      best = n;
    }
  }
  return best;
}

/** `downhill` for one field, each cell answered once: the search follows the same way by water from hundreds of places. */
export function downhillOnce(g: LandGrid, ok: Uint8Array, field: Float32Array): (c: number) => number {
  const ASK = -2;
  const known = new Int32Array(field.length).fill(ASK);
  return (c) => (known[c] === ASK ? (known[c] = downhill(g, ok, field, c)) : known[c]);
}

export const cellCentre = (g: LandGrid, c: number): LatLon => pointOf(g, (c % g.w) + 0.5, Math.floor(c / g.w) + 0.5);

/** The farthest place in sight from a point on the shortest way by water; null when no water leads on. */
export function nextInSight(g: LandGrid, ok: Uint8Array, field: Float32Array, p: LatLon, down = (c: number) => downhill(g, ok, field, c)): LatLon | null {
  let c = cellIndex(g, p);
  if (c < 0 || !Number.isFinite(field[c])) return null;
  let seen: LatLon | null = null;
  // Look further and further along the way; past the first place hidden by land, come back by smaller strides
  for (let stride = 1; ; ) {
    let n = c;
    for (let k = 0; k < stride; k++) {
      const m = down(n);
      if (m < 0) break;
      n = m;
    }
    if (n === c) break;
    const q = cellCentre(g, n);
    if (segmentClear(g, ok, p, q)) {
      seen = q;
      c = n;
      stride *= 2;
    } else if (stride === 1) break;
    else stride = Math.max(1, stride >> 2);
  }
  return seen;
}
