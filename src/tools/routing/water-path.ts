/**
 * The way round: the shortest path by water through the user's points, over the land mask, reduced
 * to a few waypoints that keep a small distance from the coast. In a passage too narrow for that
 * distance the path keeps to the middle instead of giving up. The user's own points stay where they
 * are, except one that lies on land (a quay, a harbour closed at this resolution), which is moved
 * to the nearest water that leads to the others, and reported.
 */
import { haversine, type LatLon } from '../geo';
import { cellCentre, cellIndex, cellKm, cellsWhere, distanceField, downhill, gridXY, LAND, pathClear, segmentClear, UNKNOWN, type LandGrid } from './land-grid';

/**
 * How much dearer the cells inside the margin are. Never less than IN_MARGIN, so that cutting a cape
 * short does not pay, and more right against the land, so that a narrow passage is taken in its middle.
 */
const IN_MARGIN = 3;
const AGAINST_LAND = 6;
/** Share of the margin still kept where one waypoint fewer is worth it. */
const LOOSE = 0.5;

export interface WaterPoint extends LatLon {
  /** Index of the user's point this is; absent on a waypoint added to go round. */
  user?: number;
}

export interface Snap {
  /** Index of the user's point that lay on land. */
  index: number;
  to: LatLon;
  km: number;
}

export interface WaterPathOk {
  ok: true;
  path: WaterPoint[];
  snaps: Snap[];
  /** Part of the path crosses cells no tile could be read for. */
  unknown: boolean;
  /** 1 where a boat may go: water at the asked distance from the coast, or the narrow passages this path needs. */
  passable: Uint8Array;
}

export interface WaterPathFail {
  ok: false;
  /** `inland`: a point far from any water. `no-way`: no water joins the points in this area. */
  reason: 'inland' | 'no-way';
  /** The user's point concerned, or the end of the leg without a way. */
  index: number;
}

export type WaterPath = WaterPathOk | WaterPathFail;

export interface FollowOptions {
  marginKm: number;
  /** A point on land further than this from navigable water is refused. */
  maxSnapKm: number;
}

/** Distance to the nearest land, in half cells, capped at 255 (two-pass chamfer). */
export function landDistance(g: LandGrid): Uint8Array {
  const { w, h, cells } = g;
  const d = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = cells[i] === LAND ? 0 : 255;
  const relax = (i: number, n: number, cost: number) => {
    if (d[n] + cost < d[i]) d[i] = d[n] + cost;
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (d[i] === 0) continue;
      if (x > 0) relax(i, i - 1, 2);
      if (y === 0) continue;
      relax(i, i - w, 2);
      if (x > 0) relax(i, i - w - 1, 3);
      if (x < w - 1) relax(i, i - w + 1, 3);
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (d[i] === 0) continue;
      if (x < w - 1) relax(i, i + 1, 2);
      if (y === h - 1) continue;
      relax(i, i + w, 2);
      if (x > 0) relax(i, i + w - 1, 3);
      if (x < w - 1) relax(i, i + w + 1, 3);
    }
  return d;
}

/** Number of each body of water, 0 on land: two points communicate when they carry the same number. */
function bodies(g: LandGrid, ok: Uint8Array): Int32Array {
  const { w } = g;
  const label = new Int32Array(ok.length);
  // A cell enters the stack once, when it is numbered
  const stack = new Int32Array(ok.length);
  let next = 0;
  for (let s = 0; s < ok.length; s++) {
    if (!ok[s] || label[s]) continue;
    label[s] = ++next;
    stack[0] = s;
    let top = 1;
    const visit = (n: number) => {
      if (ok[n] && !label[n]) {
        label[n] = next;
        stack[top++] = n;
      }
    };
    while (top > 0) {
      const c = stack[--top];
      const x = c % w;
      if (x > 0) visit(c - 1);
      if (x < w - 1) visit(c + 1);
      if (c >= w) visit(c - w);
      if (c + w < ok.length) visit(c + w);
    }
  }
  return label;
}

/** Nearest cell of each body of water within `maxKm` of a point. */
function nearestWaters(g: LandGrid, label: Int32Array, p: LatLon, maxKm: number): Map<number, { cell: number; km: number }> {
  const out = new Map<number, { cell: number; km: number }>();
  const { x, y } = gridXY(g, p);
  const km = cellKm(g, p.lat);
  const r = Math.ceil(maxKm / km);
  for (let j = Math.max(0, Math.floor(y) - r); j <= Math.min(g.h - 1, Math.floor(y) + r); j++)
    for (let i = Math.max(0, Math.floor(x) - r); i <= Math.min(g.w - 1, Math.floor(x) + r); i++) {
      const c = j * g.w + i;
      if (!label[c]) continue;
      const inside = i === Math.floor(x) && j === Math.floor(y);
      const d = inside ? 0 : Math.hypot(i + 0.5 - x, j + 0.5 - y) * km;
      if (d > maxKm) continue;
      const held = out.get(label[c]);
      if (!held || d < held.km) out.set(label[c], { cell: c, km: d });
    }
  return out;
}

/** The points put on one body of water they all reach, the closest such body overall. */
function snapAll(g: LandGrid, label: Int32Array, points: LatLon[], maxKm: number): { ok: true; at: LatLon[]; snaps: Snap[] } | WaterPathFail {
  const near = points.map((p) => nearestWaters(g, label, p, maxKm));
  const inland = near.findIndex((m) => m.size === 0);
  if (inland >= 0) return { ok: false, reason: 'inland', index: inland };
  let best: { body: number; sum: number } | null = null;
  for (const body of near[0].keys()) {
    if (!near.every((m) => m.has(body))) continue;
    const sum = near.reduce((s, m) => s + m.get(body)!.km, 0);
    if (!best || sum < best.sum) best = { body, sum };
  }
  if (!best) {
    const index = near.findIndex((_, i) => i > 0 && ![...near[0].keys()].some((k) => near.slice(1, i + 1).every((o) => o.has(k))));
    return { ok: false, reason: 'no-way', index: Math.max(1, index) };
  }
  const body = best.body;
  const snaps: Snap[] = [];
  const at = points.map((p, index) => {
    const hit = near[index].get(body)!;
    if (hit.km === 0) return { lat: p.lat, lon: p.lon };
    const to = cellCentre(g, hit.cell);
    snaps.push({ index, to, km: haversine(p, to) });
    return to;
  });
  return { ok: true, at, snaps };
}

const lonDelta = (a: number, b: number) => ((((b - a + 180) % 360) + 360) % 360) - 180;

/** From each kept point, the farthest one in sight along the way. */
function corners(g: LandGrid, ok: Uint8Array, way: LatLon[]): LatLon[] {
  const out = [way[0]];
  const last = way.length - 1;
  for (let i = 0; i < last; ) {
    let lo = i + 1;
    if (segmentClear(g, ok, way[i], way[last])) lo = last;
    else {
      // Double the reach while it stays in sight, then close in on the last visible point
      let reach = 2;
      while (i + reach < last && segmentClear(g, ok, way[i], way[i + reach])) {
        lo = i + reach;
        reach *= 2;
      }
      let hi = Math.min(last, i + reach);
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (segmentClear(g, ok, way[i], way[mid])) lo = mid;
        else hi = mid;
      }
    }
    out.push(way[lo]);
    i = lo;
  }
  return out;
}

/** Corners pulled tight against the coast's margin, and dropped when no longer needed. */
function tighten(g: LandGrid, ok: Uint8Array, path: LatLon[]): LatLon[] {
  const out = path.slice();
  for (let round = 0; round < 12; round++) {
    let moved = false;
    for (let k = 1; k < out.length - 1; k++) {
      const a = out[k - 1];
      const b = out[k + 1];
      if (segmentClear(g, ok, a, b)) {
        out.splice(k--, 1);
        moved = true;
        continue;
      }
      const before = out[k];
      // Slide the corner towards one neighbour, then the other, as far as both sides stay clear
      for (const to of [a, b]) {
        const from = out[k];
        const at = (t: number): LatLon => ({ lat: from.lat + (to.lat - from.lat) * t, lon: from.lon + lonDelta(from.lon, to.lon) * t });
        let good = 0;
        let bad = 1;
        for (let n = 0; n < 12; n++) {
          const t = (good + bad) / 2;
          const q = at(t);
          if (segmentClear(g, ok, a, q) && segmentClear(g, ok, q, b)) good = t;
          else bad = t;
        }
        if (good > 0) out[k] = at(good);
      }
      if (haversine(before, out[k]) > cellKm(g, before.lat) / 4) moved = true;
    }
    if (!moved) break;
  }
  return out;
}

/** Waypoints that can go without coming much closer to the coast. */
function thinOut(g: LandGrid, ok: Uint8Array, path: LatLon[]): LatLon[] {
  const out = path.slice();
  for (let k = 1; k < out.length - 1; ) {
    if (segmentClear(g, ok, out[k - 1], out[k + 1])) out.splice(k, 1);
    else k++;
  }
  return out;
}

export function followWater(g: LandGrid, points: LatLon[], opts: FollowOptions): WaterPath {
  const water = cellsWhere(g, (s) => s !== LAND);
  const placed = snapAll(g, bodies(g, water), points, opts.maxSnapKm);
  if (!placed.ok) return placed;

  // Half cells from centre to centre: two more than the margin, since land may fill its cell up to the corner
  const wanted = Math.min(254, Math.ceil((2 * opts.marginKm) / cellKm(g, points[0].lat)) + 2);
  const dist = landDistance(g);
  const atLeast = (min: number) => {
    const out = new Uint8Array(dist.length);
    for (let i = 0; i < out.length; i++) out[i] = dist[i] >= min ? 1 : 0;
    return out;
  };
  const passable = atLeast(wanted);

  const at = placed.at;
  const ways: (LatLon[] | null)[] = [];
  for (let leg = 1; leg < at.length; leg++) {
    const a = at[leg - 1];
    const b = at[leg];
    if (segmentClear(g, passable, a, b)) {
      ways.push(null);
      continue;
    }
    const from = cellIndex(g, a);
    const weight = (c: number) => (dist[c] >= wanted ? 1 : IN_MARGIN + ((AGAINST_LAND - IN_MARGIN) * (wanted - dist[c])) / wanted);
    const field = distanceField(g, water, b, { weight, maxWeight: AGAINST_LAND, until: from });
    if (!Number.isFinite(field[from])) return { ok: false, reason: 'no-way', index: leg };
    const way: LatLon[] = [a];
    const reach = Math.ceil(wanted / 2);
    let before = from;
    const beside: number[] = [];
    for (let c = from; c >= 0; c = downhill(g, water, field, c)) {
      if (c !== from) {
        way.push(cellCentre(g, c));
        beside.push(Math.floor(before / g.w) * g.w + (c % g.w), Math.floor(c / g.w) * g.w + (before % g.w));
      }
      before = c;
      if (dist[c] >= wanted) continue;
      // Too narrow for the margin: open the passage around the way, no closer to land than the way itself
      const cx = c % g.w;
      const cy = Math.floor(c / g.w);
      for (let y = Math.max(0, cy - reach); y <= Math.min(g.h - 1, cy + reach); y++)
        for (let x = Math.max(0, cx - reach); x <= Math.min(g.w - 1, cx + reach); x++) if (dist[y * g.w + x] >= dist[c]) passable[y * g.w + x] = 1;
    }
    // A diagonal move leans on the two cells beside it: where the way would otherwise be cut, they open too
    if (!Number.isFinite(distanceField(g, passable, b, { until: from })[from])) for (const c of beside) passable[c] = 1;
    // The last cell holds the destination: its exact position replaces the centre
    if (way.length > 1) way.pop();
    way.push(b);
    ways.push(way);
  }

  const loose = atLeast(wanted * LOOSE);
  for (let i = 0; i < loose.length; i++) loose[i] |= passable[i];
  const path: WaterPoint[] = [{ ...at[0], user: 0 }];
  ways.forEach((way, k) => {
    if (way) path.push(...thinOut(g, loose, tighten(g, passable, corners(g, passable, way))).slice(1, -1));
    path.push({ ...at[k + 1], user: k + 1 });
  });
  const known = cellsWhere(g, (s) => s !== UNKNOWN);
  return { ok: true, path, snaps: placed.snaps, unknown: !pathClear(g, known, path), passable };
}
