/**
 * The way from sea to sea on a mask of the whole world: cells of about 20 km, round the globe, with
 * the canals and straits of ocean-passages.ts as crossings from one open water to another. It chooses
 * the way round the continents; the fine mask of land-tiles.ts keeps the work near the shore.
 */
import { bearing, destination, haversine, type LatLon } from '../geo';
import { cellIndex, cellKm, LAND, mercX, mercY, pointOf, segmentClear, UNKNOWN, WATER, type LandGrid } from './land-grid';
import { OCEAN_PASSAGES, type OceanPassage } from './ocean-passages';
import { corners, landDistance, tighten } from './water-path';

/** Cells round the world. */
export const OCEAN_WORLD = 2048;
const NORTH = 72;
const SOUTH = -60;
/** Berth given to the coast where there is room, km: small islands and shoals lie off it. */
const BERTH_KM = 25;
const IN_BERTH = 2;
const AGAINST_LAND = 3;
/** What a transit is worth, km: a canal is taken for the weeks it saves, not for a day. */
const CANAL_KM = 600;
const SEEDS_MAX_KM = 1e6;

/** Waters closed by ice most of the year, or all of it: never offered, whatever the distance. */
const icy = (lat: number, lon: number) => (lat > 66 && (lon < -58 || lon > 68)) || lat > 71.8 || lat < -58;

/** The whole world between the ices, nothing read yet. */
export function oceanGrid(): LandGrid {
  const y0 = Math.floor(mercY(NORTH, OCEAN_WORLD));
  const h = Math.ceil(mercY(SOUTH, OCEAN_WORLD)) - y0;
  return { world: OCEAN_WORLD, x0: 0, y0, w: OCEAN_WORLD, h, cells: new Uint8Array(OCEAN_WORLD * h).fill(UNKNOWN) };
}

/** Where a boat may start or end a crossing: cells of the world, with the way already made from the port, km. */
export type Seeds = Map<number, number>;

export interface OceanStretch {
  points: LatLon[];
  /** Set when these points are the track of a passage. */
  passage?: OceanPassage;
}

interface Link {
  to: number;
  km: number;
  passage: OceanPassage;
  reverse: boolean;
}

const trackKm = (t: readonly LatLon[]) => t.reduce((s, p, i) => s + (i ? haversine(t[i - 1], p) : 0), 0);

/** How far aside of the great circle a corner is tried, km. */
const ASIDE_KM = [0, 30, 60, 120, 240, 480, 900];
const SHARES = [0.15, 0.3, 0.4, 0.5, 0.6, 0.7, 0.85];

/**
 * Corners moved to where the way is shortest: found cell by cell, it runs along rows and diagonals,
 * and an islet in the middle of an ocean may leave a corner hundreds of miles from the great circle.
 */
function nearGreatCircle(g: LandGrid, ok: Uint8Array, path: LatLon[]): LatLon[] {
  const out = path.slice();
  for (let round = 0; round < 3; round++) {
    let moved = false;
    for (let k = 1; k < out.length - 1; k++) {
      const [a, b] = [out[k - 1], out[k + 1]];
      const len = haversine(a, b);
      const now = haversine(a, out[k]) + haversine(out[k], b);
      const better = SHARES.flatMap((share) => {
        const on = destination(a, bearing(a, b), len * share);
        const course = bearing(on, b);
        return ASIDE_KM.flatMap((km) => [90, -90].map((side) => destination(on, course + side, km)));
      })
        .map((p) => ({ p, km: haversine(a, p) + haversine(p, b) }))
        .filter((x) => x.km < now - 1)
        .sort((x, y) => x.km - y.km)
        .find((x) => segmentClear(g, ok, a, x.p) && segmentClear(g, ok, x.p, b));
      if (!better) continue;
      out[k] = better.p;
      moved = true;
    }
    if (!moved) break;
  }
  return out;
}

export class OceanSearch {
  /** What a cell costs, per km; 0 where there is no way. */
  private weight = new Uint8Array(0);
  private rowKm: Float64Array;
  private links = new Map<number, Link[]>();

  constructor(readonly grid: LandGrid) {
    this.rowKm = Float64Array.from({ length: grid.h }, (_, y) => cellKm(grid, pointOf(grid, 0, y + 0.5).lat));
    for (const p of OCEAN_PASSAGES) {
      const [a, b] = [this.cell(p.track[0]), this.cell(p.track[p.track.length - 1])];
      const km = trackKm(p.track) + (p.canal ? CANAL_KM : 0);
      const add = (from: number, link: Link) => this.links.set(from, [...(this.links.get(from) ?? []), link]);
      add(a, { to: b, km, passage: p, reverse: false });
      add(b, { to: a, km, passage: p, reverse: true });
    }
    this.refresh();
  }

  cell(p: LatLon): number {
    return cellIndex(this.grid, p);
  }

  /** The mask changed: berth and closures again. */
  refresh(): void {
    const g = this.grid;
    for (let y = 0; y < g.h; y++) {
      const lat = pointOf(g, 0, y + 0.5).lat;
      if (lat < 64 && lat > -57) continue;
      for (let x = 0; x < g.w; x++) if (icy(lat, pointOf(g, x + 0.5, y + 0.5).lon)) g.cells[y * g.w + x] = LAND;
    }
    // A passage opens on both seas, however tight the cell is
    for (const c of this.links.keys()) g.cells[c] = WATER;
    const dist = landDistance(g);
    const out = new Uint8Array(g.cells.length);
    for (let y = 0; y < g.h; y++) {
      const wanted = Math.ceil((2 * BERTH_KM) / this.rowKm[y]) + 1;
      for (let x = 0; x < g.w; x++) {
        const c = y * g.w + x;
        out[c] = dist[c] === 0 ? 0 : dist[c] >= wanted ? 1 : dist[c] > 2 ? IN_BERTH : AGAINST_LAND;
      }
    }
    this.weight = out;
  }

  open(c: number): boolean {
    return c >= 0 && this.weight[c] > 0;
  }

  /** The shortest way between two sets of cells, as stretches of open sea and passages; null when there is none. */
  find(from: Seeds, to: Seeds, goal: LatLon): OceanStretch[] | null {
    const { grid: g, weight, rowKm } = this;
    const { w } = g;
    const n = weight.length;
    const cost = new Float32Array(n).fill(Infinity);
    const parent = new Int32Array(n).fill(-1);
    const width = 6;
    const ring = 512;
    const buckets: number[][] = Array.from({ length: ring }, () => []);
    const later: number[] = [];
    // The cells know their place once: the straight distance left is asked for thousands of them
    const ahead = (c: number) => haversine(pointOf(g, (c % w) + 0.5, Math.floor(c / w) + 0.5), goal) * 0.995;
    let b = 0;
    let waiting = 0;
    const put = (c: number, km: number, by: number) => {
      if (km >= cost[c]) return;
      cost[c] = km;
      parent[c] = by;
      const k = Math.max(b, Math.floor((km + ahead(c)) / width));
      if (k - b >= ring) later.push(c);
      else buckets[k % ring].push(c);
      waiting++;
    };
    b = Math.floor(Math.min(...[...from].filter(([c]) => this.open(c)).map(([c, km]) => km + ahead(c)), SEEDS_MAX_KM) / width);
    for (const [c, km] of from) if (this.open(c)) put(c, km, -1);
    let best = Infinity;
    let last = -1;
    const done = new Uint8Array(n);
    for (; waiting > 0 && b * width < best; b++) {
      // Far ones wait aside until the ring reaches them
      if (b % (ring >> 1) === 0 && later.length)
        for (const c of later.splice(0)) {
          const k = Math.max(b, Math.floor((cost[c] + ahead(c)) / width));
          if (k - b >= ring) later.push(c);
          else buckets[k % ring].push(c);
        }
      const slot = b % ring;
      while (buckets[slot].length) {
        const list = buckets[slot];
        buckets[slot] = [];
        for (const c of list) {
          waiting--;
          if (done[c]) continue;
          done[c] = 1;
          const d = cost[c];
          const end = to.get(c);
          if (end !== undefined && d + end < best) {
            best = d + end;
            last = c;
          }
          const y = (c / w) | 0;
          const x = c - y * w;
          const step = rowKm[y] * weight[c];
          const slant = step * Math.SQRT2;
          const e = x === w - 1 ? c - w + 1 : c + 1;
          const o = x === 0 ? c + w - 1 : c - 1;
          const s = y < g.h - 1 ? w : 0;
          const u = y > 0 ? -w : 0;
          const we = weight[e] > 0;
          const wo = weight[o] > 0;
          const ws = s !== 0 && weight[c + s] > 0;
          const wn = u !== 0 && weight[c + u] > 0;
          if (we) put(e, d + step, c);
          if (wo) put(o, d + step, c);
          if (ws) put(c + s, d + step, c);
          if (wn) put(c + u, d + step, c);
          if (we && ws && weight[e + s]) put(e + s, d + slant, c);
          if (we && wn && weight[e + u]) put(e + u, d + slant, c);
          if (wo && ws && weight[o + s]) put(o + s, d + slant, c);
          if (wo && wn && weight[o + u]) put(o + u, d + slant, c);
          for (const l of this.links.get(c) ?? []) put(l.to, d + l.km, c);
        }
      }
    }
    if (last < 0) return null;
    const way: number[] = [];
    for (let c = last; c >= 0; c = parent[c]) way.push(c);
    return this.stretches(way.reverse());
  }

  private stretches(way: number[]): OceanStretch[] {
    const { w } = this.grid;
    const out: OceanStretch[] = [];
    let run: number[] = [way[0]];
    const close = (first?: LatLon, end?: LatLon) => {
      if (run.length > 1 || first || end) out.push({ points: this.pull(run, first, end) });
    };
    let entry: LatLon | undefined;
    for (let i = 1; i < way.length; i++) {
      const [a, b] = [way[i - 1], way[i]];
      const dx = Math.abs((a % w) - (b % w));
      const near = (dx <= 1 || dx === w - 1) && Math.abs(Math.floor(a / w) - Math.floor(b / w)) <= 1;
      const link = near ? undefined : this.links.get(a)?.find((l) => l.to === b);
      if (!link) {
        run.push(b);
        continue;
      }
      const track = link.reverse ? link.passage.track.slice().reverse() : link.passage.track;
      close(entry, track[0]);
      out.push({ points: track.slice(), passage: link.passage });
      entry = track[track.length - 1];
      run = [b];
    }
    close(entry);
    return out;
  }

  /** The part of the world a run of cells goes through, unrolled past the 180th meridian, with what is open to it. */
  private around(run: number[]): { g: LandGrid; ok: Uint8Array } {
    const { grid, weight } = this;
    const { w, h } = grid;
    let x = run[0] % w;
    let [lo, hi] = [x, x];
    for (const c of run) {
      const d = (c % w) - (((x % w) + w) % w);
      x += d > w / 2 ? d - w : d < -w / 2 ? d + w : d;
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    lo -= 40;
    const width = Math.min(w, hi - lo + 41);
    const g: LandGrid = { world: grid.world, x0: lo, y0: grid.y0, w: width, h, cells: new Uint8Array(width * h) };
    const ok = new Uint8Array(width * h);
    for (let y = 0; y < h; y++)
      for (let i = 0; i < width; i++) {
        const c = y * w + ((((lo + i) % w) + w) % w);
        g.cells[y * width + i] = grid.cells[c];
        ok[y * width + i] = weight[c] === 1 ? 1 : 0;
      }
    // Where there is no room for the berth, the way itself is open, and what is no closer to the land
    for (const c of run) {
      const cy = Math.floor(c / w);
      const cx = ((((c % w) - lo) % w) + w) % w;
      for (let y = Math.max(0, cy - 1); y <= Math.min(h - 1, cy + 1); y++)
        for (let i = Math.max(0, cx - 1); i <= Math.min(width - 1, cx + 1); i++) {
          const k = weight[y * w + ((((lo + i) % w) + w) % w)];
          if (k > 0 && k <= weight[c]) ok[y * width + i] = 1;
        }
    }
    return { g, ok };
  }

  /** A run of cells as few great circles. */
  private pull(run: number[], first?: LatLon, end?: LatLon): LatLon[] {
    const { w } = this.grid;
    const centre = (c: number) => pointOf(this.grid, (c % w) + 0.5, Math.floor(c / w) + 0.5);
    const way = run.map(centre);
    if (first) way[0] = first;
    if (end) way.length > 1 || !first ? (way[way.length - 1] = end) : way.push(end);
    if (way.length < 3) return way;
    const { g, ok } = this.around(run);
    return nearGreatCircle(g, ok, tighten(g, ok, corners(g, ok, way)));
  }
}

/** World cells under a tile of the same grid, by column and row. */
export const oceanColumn = (lon: number) => Math.floor(mercX(lon, OCEAN_WORLD));
