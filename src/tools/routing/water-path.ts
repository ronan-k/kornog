/**
 * The way round: the shortest path by water through the user's points, over the land mask, reduced
 * to a few waypoints that keep the distance asked from the coast. In a passage too narrow for that
 * distance the path keeps to the middle instead of giving up. The user's own points stay where they
 * are, except one that lies on land (a quay, a harbour closed at this resolution), which is moved
 * to the nearest water that leads to the others, and reported.
 */
import { haversine, type LatLon } from '../geo';
import { keepTable, OFF_GROUND, type KeepOut } from './keep-out';
import { cellCentre, cellIndex, cellKm, cellsWhere, connected, distanceField, downhill, gridXY, LAND, pathClear, segmentClear, UNKNOWN, type LandGrid } from './land-grid';

/**
 * How much dearer the cells inside the margin are. Never less than IN_MARGIN, so that cutting a cape
 * short does not pay, and more right against the land, so that a narrow passage is taken in its middle.
 */
const IN_MARGIN = 3;
const AGAINST_LAND = 6;
/** The ground of a charted danger is dearer than the margin of the coast, and much dearer at the mark: a way forced across it stays away from the mark. */
const ON_GROUND = 4;
const AT_MARK = 40;
/** The distance table overstates by up to this factor, worst for a knight's move (5 half cells for 4.47). */
const CHAMFER = Math.sqrt(5) / 2;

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
  /** 1 where a boat may go: water at the asked distance from the coast and off the ground of charted dangers, or the narrow passages this path needs. */
  passable: Uint8Array;
  /** The user's legs, by index, whose path was drawn with the ground of a charted danger in its way: it runs along one, or across it. */
  zoneLegs: number[];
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
  /** Ground of charted dangers to keep off where there is another way. */
  zones?: readonly KeepOut[];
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
export function corners(g: LandGrid, ok: Uint8Array, way: LatLon[]): LatLon[] {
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
export function tighten(g: LandGrid, ok: Uint8Array, path: LatLon[]): LatLon[] {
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

interface Ground {
  keep: Uint8Array;
  beside: Uint8Array;
  owner: Uint16Array;
}
/** The tables of the grounds depend on the mask's frame and the margin, not on its land: built once for the rounds of one search. */
const grounds = new WeakMap<readonly KeepOut[], { g: LandGrid; wanted: number; ground: Ground }>();
function groundOf(g: LandGrid, zones: readonly KeepOut[], wanted: number): Ground {
  const held = grounds.get(zones);
  if (held && held.g === g && held.wanted === wanted) return held.ground;
  const beside = new Uint8Array(g.w * g.h);
  const owner = new Uint16Array(g.w * g.h);
  const ground = { keep: keepTable(g, zones, wanted, beside, owner), beside, owner };
  grounds.set(zones, { g, wanted, ground });
  return ground;
}

export function followWater(g: LandGrid, points: LatLon[], opts: FollowOptions): WaterPath {
  const water = cellsWhere(g, (s) => s !== LAND);
  const placed = snapAll(g, bodies(g, water), points, opts.maxSnapKm);
  if (!placed.ok) return placed;

  // Half cells from centre to centre: three more than the margin, since both the land and the boat may be in the near corner of their cell
  const wanted = Math.min(254, Math.ceil((2 * opts.marginKm * CHAMFER) / cellKm(g, points[0].lat)) + 3);
  const dist = landDistance(g);
  const ground = opts.zones?.length ? groundOf(g, opts.zones, wanted) : null;
  const keep = ground?.keep ?? null;
  const beside = ground?.beside ?? null;
  const owner = ground?.owner ?? null;
  // A plain loop: Uint8Array.from with a function is many times slower on millions of cells
  const passable = new Uint8Array(dist.length);
  for (let i = 0; i < dist.length; i++) passable[i] = dist[i] >= wanted && (!keep || keep[i] === OFF_GROUND) ? 1 : 0;

  // With grounds, a straight leg is judged on the water as it is before any passage is opened: one opened for a leg must not let the next one through
  const straight = keep ? passable.slice() : passable;

  const at = placed.at;
  const ways: (LatLon[] | null)[] = [];
  const zoneLegs: number[] = [];
  for (let leg = 1; leg < at.length; leg++) {
    const a = at[leg - 1];
    const b = at[leg];
    if (segmentClear(g, straight, a, b)) {
      ways.push(null);
      continue;
    }
    const from = cellIndex(g, a);
    const coast = (c: number) => (dist[c] >= wanted ? 1 : IN_MARGIN + ((AGAINST_LAND - IN_MARGIN) * (wanted - dist[c])) / wanted);
    // A ground adds to what the coast already costs: in a narrow channel too, the water off the ground is the cheaper
    const weight = keep ? (c: number) => (keep[c] === OFF_GROUND ? coast(c) : coast(c) - 1 + ON_GROUND + (AT_MARK - ON_GROUND) * ((wanted - keep[c]) / wanted) ** 2) : coast;
    const field = distanceField(g, water, b, { weight, maxWeight: keep ? AGAINST_LAND + AT_MARK - 1 : AGAINST_LAND, until: from });
    if (!Number.isFinite(field[from])) return { ok: false, reason: 'no-way', index: leg };
    const way: LatLon[] = [a];
    const reach = Math.ceil(wanted / 2);
    let before = from;
    /** Cells beside each diagonal move, with the two cells of the move. */
    const leaning: number[] = [];
    // A cell is opened only when it is no closer to land than the way itself (as far as the margin goes), and no deeper in the ground the way is on: never on the ground of another danger
    const noDeeper = (n: number, c: number) => (keep ? Math.min(dist[n], wanted) >= Math.min(dist[c], wanted) && (keep[n] === OFF_GROUND || (keep[n] >= keep[c] && owner![n] === owner![c])) : dist[n] >= dist[c]);
    for (let c = from; c >= 0; c = downhill(g, water, field, c, keep ? weight : undefined)) {
      if (c !== from) {
        way.push(cellCentre(g, c));
        leaning.push(Math.floor(before / g.w) * g.w + (c % g.w), before, c, Math.floor(c / g.w) * g.w + (before % g.w), before, c);
      }
      before = c;
      if (dist[c] >= wanted && (!keep || keep[c] === OFF_GROUND)) continue;
      // Too narrow for the margin, or across a ground: open the passage around the way
      passable[c] = 1;
      const cx = c % g.w;
      const cy = Math.floor(c / g.w);
      for (let y = Math.max(0, cy - reach); y <= Math.min(g.h - 1, cy + reach); y++)
        for (let x = Math.max(0, cx - reach); x <= Math.min(g.w - 1, cx + reach); x++) if (noDeeper(y * g.w + x, c)) passable[y * g.w + x] = 1;
    }
    // A diagonal move leans on the two cells beside it: where the way would otherwise be cut, they open too
    if (!connected(g, passable, from, cellIndex(g, b)))
      for (let k = 0; k < leaning.length; k += 3) {
        const n = leaning[k];
        // Never a cell deeper in a ground than both ends of the move
        if (!keep || keep[n] >= Math.min(keep[leaning[k + 1]], keep[leaning[k + 2]])) passable[n] = 1;
      }
    // Still cut, beside marks on coarse cells: each move that stays closed gets the cell the farther from its danger
    if (keep && !connected(g, passable, from, cellIndex(g, b)))
      for (let k = 0; k < leaning.length; k += 6) {
        const x = leaning[k];
        const y = leaning[k + 3];
        if (!passable[x] && !passable[y]) passable[keep[x] >= keep[y] ? x : y] = 1;
      }
    // The last cell holds the destination: its exact position replaces the centre
    if (way.length > 1) way.pop();
    way.push(b);
    ways.push(way);
  }

  const path: WaterPoint[] = [{ ...at[0], user: 0 }];
  let clearOf: Uint8Array | null = null;
  ways.forEach((way, k) => {
    const from = path.length - 1;
    if (way) path.push(...tighten(g, passable, corners(g, passable, way)).slice(1, -1));
    path.push({ ...at[k + 1], user: k + 1 });
    if (!beside) return;
    if (!clearOf) {
      clearOf = new Uint8Array(beside.length);
      for (let i = 0; i < beside.length; i++) clearOf[i] = beside[i] ? 0 : 1;
    }
    if (!pathClear(g, clearOf, path.slice(from))) zoneLegs.push(k);
  });
  const known = cellsWhere(g, (s) => s !== UNKNOWN);
  return { ok: true, path, snaps: placed.snaps, unknown: !pathClear(g, known, path), passable, zoneLegs };
}
