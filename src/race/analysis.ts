/**
 * After the race: tacks and gybes with what each one cost, speed against the polar, time on each
 * point of sail, and two boats side by side. Everything is worked out from positions and times, so
 * it does as well with someone else's GPX file as with our own track.
 */
import { rad, type LatLon } from '../tools/geo';
import type { TrackPoint } from '../tools/logbook';
import { angleDiff } from '../tools/nav-math';
import { adjustPolar, polarSpeed, totalEfficiency, type Polar, type SailSettings } from '../tools/polars';
import { pointOfSail, POINTS_OF_SAIL, type PointOfSail } from './course';
import { bearingOf, distanceM, dot, MS_PER_KN, nearLon, norm, polar as vec, toLocal } from './plane';
import { targetsFor } from './targets';
import type { Tack } from './wind';

export interface Sample extends TrackPoint {
  sogKn: number;
  /** Null when hardly moving. */
  cog: number | null;
}

/** Half-width of the smoothing window, ms: long enough to calm GPS noise, short enough for a tack. */
const SMOOTH_MS = 4000;
/** Two points further apart than this do not belong to the same piece of track. */
export const TRACK_GAP_MS = 90_000;
const AXIS_MS = 240_000;
/** At the finish nothing is left to sail: the leg is read from this long before it. */
const LAST_AXIS_MS = 60_000;

/** Speed and course at each point, from the positions a few seconds before and after it. */
export function smoothTrack(points: TrackPoint[]): Sample[] {
  let lo = 0;
  let hi = 0;
  return points.map((p, i) => {
    while (points[lo].t < p.t - SMOOTH_MS) lo++;
    hi = Math.max(hi, i);
    while (hi + 1 < points.length && points[hi + 1].t <= p.t + SMOOTH_MS) hi++;
    // Sparse tracks: at least the neighbours, unless a gap separates them
    let a = lo;
    let b = hi;
    if (a === i && i > 0 && p.t - points[i - 1].t <= TRACK_GAP_MS) a = i - 1;
    if (b === i && i + 1 < points.length && points[i + 1].t - p.t <= TRACK_GAP_MS) b = i + 1;
    const dt = (points[b].t - points[a].t) / 1000;
    if (dt <= 0) return { ...p, sogKn: 0, cog: null };
    const v = toLocal(points[a], points[b]);
    const sogKn = norm(v) / dt / MS_PER_KN;
    return { ...p, sogKn, cog: sogKn > 0.3 ? bearingOf(v) : null };
  });
}

export interface AnalysisOptions {
  windAt: (t: number) => { twd: number; twsKn: number | null };
  polar: Polar;
  sail: SailSettings;
}

export interface Maneuver {
  kind: 'tack' | 'gybe';
  t: number;
  at: LatLon;
  /** The new tack. */
  to: Tack;
  /** Metres and seconds lost along the wind against the VMG before and after; null when it cannot be measured. */
  lossM: number | null;
  lossS: number | null;
}

export interface PointShare {
  point: PointOfSail;
  seconds: number;
  /** Share of the time, 0 to 1. */
  share: number;
  distanceM: number;
  meanKn: number;
  /** Mean speed over the polar's, or VMG over the best VMG close-hauled and dead downwind, percent; null without wind speed. */
  percent: number | null;
}

export interface Analysis {
  distanceM: number;
  durationS: number;
  meanKn: number;
  /** Best speed held for half a minute; null on a track too short or too sparse to tell. */
  bestKn: number | null;
  maneuvers: Maneuver[];
  byPoint: PointShare[];
}

/** A tack counts once held this long. */
const MIN_RUN_MS = 8000;
/** The cost is measured from 10 s before to 30 s after, against 25 s of steady sailing on each side. */
const BEFORE_S = 10;
const AFTER_S = 30;
const REFERENCE_S = 25;
/** Under this a manoeuvre is said to be free; the two sides must then make the same way, to this share. */
export const FREE_M = 1;
const ALIKE = 0.9;

interface Run {
  tack: Tack;
  from: number;
  to: number;
}

export function analyse(points: TrackPoint[], o: AnalysisOptions): Analysis {
  const s = smoothTrack(points);
  const twa = s.map((p) => (p.cog === null ? null : angleDiff(p.cog, o.windAt(p.t).twd)));
  const total = tally(s, twa, o);
  return { ...total, maneuvers: findManeuvers(s, twa, o) };
}

/** No boat holds a course closer to the wind than this: she is turning, or shooting a mark. */
const NO_GO_DEG = 25;

function findManeuvers(s: Sample[], twa: (number | null)[], o: AnalysisOptions): Maneuver[] {
  // Stretches held on one tack; near head to wind or dead downwind the side says nothing
  const runs: Run[] = [];
  let run: Run | null = null;
  s.forEach((p, i) => {
    const a = twa[i];
    if (run && p.t - s[i - 1].t > TRACK_GAP_MS) {
      runs.push(run);
      run = null;
    }
    if (a === null || Math.abs(a) < NO_GO_DEG || Math.abs(a) > 165) return;
    const tack: Tack = a > 0 ? 'starboard' : 'port';
    if (run?.tack === tack) run.to = i;
    else {
      if (run) runs.push(run);
      run = { tack, from: i, to: i };
    }
  });
  if (run) runs.push(run);
  const held = runs.filter((r) => s[r.to].t - s[r.from].t >= MIN_RUN_MS);

  const out: Maneuver[] = [];
  for (let k = 1; k < held.length; k++) {
    const a = held[k - 1];
    const b = held[k];
    if (a.tack === b.tack || s.slice(a.to, b.from + 1).some((p, j, l) => j > 0 && p.t - l[j - 1].t > TRACK_GAP_MS)) continue;
    const t = (s[a.to].t + s[b.from].t) / 2;
    const kind = (Math.abs(twa[a.to]!) + Math.abs(twa[b.from]!)) / 2 < 90 ? 'tack' : 'gybe';
    out.push({ kind, t, at: positionAt(s, t) ?? s[b.from], to: b.tack, lossM: null, lossS: null });
  }
  return out.map((m, i) => {
    const alone = (n: Maneuver | undefined) => !n || Math.abs(n.t - m.t) >= (BEFORE_S + AFTER_S + REFERENCE_S) * 1000;
    return alone(out[i - 1]) && alone(out[i + 1]) ? { ...m, ...cost(s, m, o) } : m;
  });
}

function cost(s: Sample[], m: Maneuver, o: AnalysisOptions): Pick<Maneuver, 'lossM' | 'lossS'> {
  const none = { lossM: null, lossS: null };
  const axis = vec(o.windAt(m.t).twd + (m.kind === 'gybe' ? 180 : 0), 1);
  const made = (fromS: number, toS: number): number | null => {
    const a = positionAt(s, m.t + fromS * 1000);
    const b = positionAt(s, m.t + toS * 1000);
    return a && b ? dot(toLocal(a, b), axis) : null;
  };
  const before = made(-BEFORE_S - REFERENCE_S, -BEFORE_S);
  const during = made(-BEFORE_S, AFTER_S);
  const after = made(AFTER_S, AFTER_S + REFERENCE_S);
  if (before === null || during === null || after === null) return none;
  const ref = (before + after) / 2 / REFERENCE_S;
  // Each side at its own rate: after a shift the two tacks no longer climb the axis alike
  const expected = (before * BEFORE_S + after * AFTER_S) / REFERENCE_S;
  // One side much slower than the other: a mark, a lull or another leg, not the cost of the turn
  if (ref < 0.3 || Math.min(before, after) < 0.5 * Math.max(before, after)) return none;
  const lossM = expected - during;
  // No tack is free: with a shift in the middle, that only means the axis moved
  if (lossM <= FREE_M && Math.min(before, after) < ALIKE * Math.max(before, after)) return none;
  return { lossM, lossS: lossM / ref };
}

const BEST_MS = 30_000;
/** Fixes further apart than this leave too few in the window. */
const BEST_GAP_MS = 12_000;

/**
 * Fastest half minute. A phone's error wanders by metres in a few seconds: read over so short a time
 * it adds knots. Fitted to all the fixes of the window, one bad position weighs little.
 */
function bestSpeed(p: TrackPoint[]): number | null {
  let best: number | null = null;
  let from = 0;
  for (let i = 0, j = 0; i < p.length; i++) {
    if (i > 0 && p[i].t - p[i - 1].t > BEST_GAP_MS) from = i;
    if (p[i].t - p[from].t < BEST_MS) continue;
    j = Math.max(j, from);
    while (p[i].t - p[j + 1].t >= BEST_MS) j++;
    const w = p.slice(j, i + 1).map((q) => ({ ...toLocal(p[j], q), s: (q.t - p[j].t) / 1000 }));
    const mean = (f: (q: (typeof w)[number]) => number) => w.reduce((a, q) => a + f(q), 0) / w.length;
    const [s0, x0, y0] = [mean((q) => q.s), mean((q) => q.x), mean((q) => q.y)];
    const spread = mean((q) => (q.s - s0) ** 2);
    const kn = Math.hypot(mean((q) => (q.s - s0) * (q.x - x0)), mean((q) => (q.s - s0) * (q.y - y0))) / spread / MS_PER_KN;
    best = Math.max(best ?? 0, kn);
  }
  return best;
}

const POINTS = Object.values(POINTS_OF_SAIL);

function tally(s: Sample[], twa: (number | null)[], o: AnalysisOptions): Omit<Analysis, 'maneuvers'> {
  const by = new Map(POINTS.map((point) => [point, { seconds: 0, distanceM: 0, doneM: 0, targetM: 0 }]));
  const table = adjustPolar(o.polar, o.sail.minTwa);
  let distance = 0;
  let duration = 0;
  for (let i = 1; i < s.length; i++) {
    const dt = (s[i].t - s[i - 1].t) / 1000;
    if (dt <= 0 || dt * 1000 > TRACK_GAP_MS) continue;
    // One fix a second, each a few metres off: added up raw, the error doubles the way sailed
    const d = dt * 1000 > SMOOTH_MS ? distanceM(s[i - 1], s[i]) : s[i].sogKn * MS_PER_KN * dt;
    distance += d;
    duration += dt;
    const a = twa[i];
    if (a === null) continue;
    const point = pointOfSail(a);
    const b = by.get(point)!;
    b.seconds += dt;
    b.distanceM += d;
    const tws = o.windAt(s[i].t).twsKn;
    if (tws === null) continue;
    // Close-hauled and dead downwind the way made good counts, not the speed: a pinched boat is fast against a polar that stops there
    const vmg = point === POINTS_OF_SAIL.upwind ? targetsFor(o.polar, o.sail, tws, 0).vmgKn : point === POINTS_OF_SAIL.running ? targetsFor(o.polar, o.sail, tws, 180).vmgKn : null;
    b.doneM += vmg === null ? d : d * Math.abs(Math.cos(rad(a)));
    b.targetM += (vmg ?? polarSpeed(table, a, tws) * totalEfficiency(a, tws, o.sail)) * MS_PER_KN * dt;
  }
  const sailed = [...by.values()].reduce((x, b) => x + b.seconds, 0);
  const byPoint = POINTS.map((point) => ({ point, ...by.get(point)! }))
    .filter((b) => b.seconds > 0)
    .map((b) => ({ point: b.point, seconds: b.seconds, share: b.seconds / sailed, distanceM: b.distanceM, meanKn: b.distanceM / b.seconds / MS_PER_KN, percent: b.targetM > 0 ? (b.doneM / b.targetM) * 100 : null }));
  return { distanceM: distance, durationS: duration, meanKn: duration > 0 ? distance / duration / MS_PER_KN : 0, bestKn: bestSpeed(s), byPoint };
}

/** Where a boat was at a time, between its two nearest points; null outside the track or in a gap. */
export function positionAt(points: TrackPoint[], t: number): LatLon | null {
  if (!points.length || t < points[0].t || t > points[points.length - 1].t) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  if (b.t - a.t > TRACK_GAP_MS) return null;
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  const lon = a.lon + (nearLon(b.lon, a.lon) - a.lon) * f;
  return { lat: a.lat + (b.lat - a.lat) * f, lon: Math.abs(lon) > 180 ? nearLon(lon, 0) : lon };
}

/** « Ahead » is measured along the leg being sailed: the course made over the next minutes, or the last one at the end. */
export function legAxis(points: TrackPoint[], t: number, twd: number | null): number {
  const near = (at: number) => points.reduce((a, p) => (Math.abs(p.t - at) < Math.abs(a.t - at) ? p : a));
  const made = bearingOf(toLocal(near(Math.min(t, points[points.length - 1].t - LAST_AXIS_MS)), near(t + AXIS_MS)));
  if (twd === null) return made;
  // Beating or running, the axis is the wind's
  const off = Math.abs(angleDiff(made, twd));
  return off < 60 ? twd : off > 120 ? twd + 180 : made;
}

export interface Comparison {
  /** How far the first boat is ahead along `axisDeg`, metres (negative: behind). */
  aheadM: number;
  apartM: number;
}

export function compareAt(a: TrackPoint[], b: TrackPoint[], t: number, axisDeg: number): Comparison | null {
  const pa = positionAt(a, t);
  const pb = positionAt(b, t);
  if (!pa || !pb) return null;
  const v = toLocal(pb, pa);
  return { aheadM: dot(v, vec(axisDeg, 1)), apartM: norm(v) };
}
