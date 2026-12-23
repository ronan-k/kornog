/**
 * What a recorded track says of the course sailed: its outings, its minutes, the places she turned
 * at, and the reasons for which comparing it with an ideal route would mean nothing. Pure.
 */
import { angleDiff } from '../nav-math';
import { haversine, KM_PER_NM, type LatLon } from '../geo';
import type { TrackPoint } from '../logbook';
import { bearingOf, MS_PER_KN, norm, toLocal } from '../../race/plane';
import { OUTING_GAP_MS } from '../lived-track';

const MIN = 60_000;
export const STEP_MS = MIN;
/** Slower than this she is stopped or drifting, and a phone's course means little. */
const MOVING_KN = 1;
/** Holes longer than this are not known to have been sailed straight. */
const HOLE_MS = 5 * MIN;

export const MIN_DURATION_MS = 60 * MIN;
/** The finest wind models have cells of 1.5 to 2.5 km and answer for several cells at a time. */
export const MIN_EXTENT_KM = 3 * KM_PER_NM;
export const MIN_LEG_KM = 1 * KM_PER_NM;
export const MAX_DURATION_MS = 36 * 60 * MIN;
export const MAX_LENGTH_KM = 150 * KM_PER_NM;
const MAX_HOLES = 0.2;
export const MAX_MARKS = 12;

/** One minute of the track. */
export interface Step {
  t: number;
  dt: number;
  a: LatLon;
  b: LatLon;
  km: number;
  kn: number;
  cog: number;
}

/** Sails apart by hours; the still time at both ends of each is left out. */
export function outings(points: TrackPoint[]): TrackPoint[][] {
  const spans: [number, number][] = [];
  for (let i = 1; i < points.length; i++) {
    const [q, p] = [points[i - 1], points[i]];
    if (p.t <= q.t || (haversine(q, p) * 1000) / ((p.t - q.t) / 1000) / MS_PER_KN < MOVING_KN) continue;
    const last = spans[spans.length - 1];
    if (last && q.t - points[last[1]].t <= OUTING_GAP_MS) last[1] = i;
    else spans.push([i - 1, i]);
  }
  return spans.map(([a, b]) => points.slice(a, b + 1));
}

/** Where she was, on a straight line across a hole. */
export function placeAt(points: TrackPoint[], t: number): LatLon {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const [a, b] = [points[lo], points[hi]];
  const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
  return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
}

/** The part of a track between two times, with a point at each. */
export function between(points: TrackPoint[], from: number, to: number): TrackPoint[] {
  return [{ ...placeAt(points, from), t: from }, ...points.filter((p) => p.t > from && p.t < to), { ...placeAt(points, to), t: to }];
}

export function steps(points: TrackPoint[], from = points[0].t, to = points[points.length - 1].t): Step[] {
  const out: Step[] = [];
  let a = placeAt(points, from);
  for (let t = from; t < to; t += STEP_MS) {
    const dt = Math.min(STEP_MS, to - t);
    const b = placeAt(points, t + dt);
    const v = toLocal(a, b);
    out.push({ t, dt, a, b, km: norm(v) / 1000, kn: norm(v) / (dt / 1000) / MS_PER_KN, cog: bearingOf(v) });
    a = b;
  }
  return out;
}

export type TrackRefusal = 'short' | 'small' | 'long' | 'holes';

/** Largest side of the box round the track, km. */
function extentKm(points: LatLon[]): number {
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  return haversine({ lat: Math.min(...lats), lon: Math.min(...lons) }, { lat: Math.max(...lats), lon: Math.max(...lons) });
}

/** Why this track cannot be compared, before anything is asked of the network. */
export function trackRefusal(points: TrackPoint[]): TrackRefusal | null {
  if (points.length < 2) return 'short';
  const duration = points[points.length - 1].t - points[0].t;
  if (duration < MIN_DURATION_MS) return 'short';
  const s = steps(points);
  if (duration > MAX_DURATION_MS || s.reduce((a, x) => a + x.km, 0) > MAX_LENGTH_KM) return 'long';
  if (extentKm(points) < MIN_EXTENT_KM) return 'small';
  const holes = points.reduce((a, p, i) => (i && p.t - points[i - 1].t > HOLE_MS ? a + p.t - points[i - 1].t : a), 0);
  return holes > MAX_HOLES * duration ? 'holes' : null;
}

/* ------------------------------------------------------------------ boards and marks */

/** A forecast wind is easily 15° off: the bounds are wide. */
const BEAT_TO = 70;
const RUN_FROM = 120;
/** Helm, waves and a small shift stay within this. */
const SAME_BOARD_DEG = 25;
/** The course of now is that of these last minutes. */
const RECENT = 5;
/** Running deep, a gybe turns her much less than a tack. */
const MIN_TURN_DEG = { beat: 50, run: 30, reach: Infinity };
const MARK_TURN_DEG = 30;
const MARK_BOARD_MS = 3 * MIN;
const TURN_BOARD_MS = 2 * MIN;
const MARK_APART_MS = 5 * MIN;
const MARK_APART_KM = 0.4 * KM_PER_NM;

export type Way = 'beat' | 'reach' | 'run';
export type WindFrom = (p: LatLon, t: number) => { twd: number; twsKn: number } | null;

interface Board {
  from: number;
  to: number;
  /** Courses as she came onto it and as she left it. */
  entry: number;
  exit: number;
  way: Way;
}

export const wayOf = (twa: number): Way => (Math.abs(twa) < BEAT_TO ? 'beat' : Math.abs(twa) > RUN_FROM ? 'run' : 'reach');

const courseOf = (s: Step[]): number => bearingOf(toLocal(s[0].a, s[s.length - 1].b));

/** Stretches on one course, those shorter than `minMs` left out. */
function boards(all: Step[], wind: WindFrom, minMs: number): Board[] {
  const groups: Step[][] = [];
  for (const s of all) {
    if (s.kn < MOVING_KN) continue;
    const g = groups[groups.length - 1];
    if (g && Math.abs(angleDiff(courseOf(g.slice(-RECENT)), s.cog)) <= SAME_BOARD_DEG) g.push(s);
    else groups.push([s]);
  }
  return groups.flatMap((g): Board[] => {
    const [a, z] = [g[0], g[g.length - 1]];
    if (z.t + z.dt - a.t < minMs) return [];
    const mid = g[g.length >> 1];
    const w = wind(mid.a, mid.t);
    return w ? [{ from: a.t, to: z.t + z.dt, entry: courseOf(g.slice(0, RECENT)), exit: courseOf(g.slice(-RECENT)), way: wayOf(angleDiff(courseOf(g), w.twd)) }] : [];
  });
}

const sameWind = (a: Board, b: Board) => a.way === b.way && a.way !== 'reach';

/** Times she tacked or gybed: a wide turn that leaves her beating, or running, as before. */
export function turns(all: Step[], wind: WindFrom): number[] {
  const b = boards(all, wind, TURN_BOARD_MS);
  return b.slice(1).flatMap((x, i) => (sameWind(b[i], x) && Math.abs(angleDiff(b[i].exit, x.entry)) >= MIN_TURN_DEG[x.way] ? [(b[i].to + x.from) / 2] : []));
}

/**
 * Times she passed what must have been a mark or a headland: she changed course, and not by tacking
 * or gybing toward the same place. A buoy passed in the middle of a beat is not seen.
 */
export function guessMarks(points: TrackPoint[], wind: WindFrom): number[] {
  const all = steps(points);
  const b = boards(all, wind, MARK_BOARD_MS);
  const out: number[] = [];
  const end = points[points.length - 1];
  const far = (t: number, o: number) => Math.abs(t - o) >= MARK_APART_MS && haversine(placeAt(points, t), placeAt(points, o)) >= MARK_APART_KM;
  b.slice(1).forEach((x, i) => {
    if (sameWind(b[i], x) || Math.abs(angleDiff(b[i].exit, x.entry)) < MARK_TURN_DEG) return;
    const t = (b[i].to + x.from) / 2;
    if (far(t, out[out.length - 1] ?? points[0].t) && far(t, end.t)) out.push(t);
  });
  return out;
}

export type CourseRefusal = 'laps' | 'loop';

/** Why these legs cannot be judged on a forecast wind. */
export function courseRefusal(places: LatLon[]): CourseRefusal | null {
  const legs = places.slice(1).map((p, i) => haversine(places[i], p));
  if (legs.length > MAX_MARKS + 1) return 'laps';
  if (legs.length === 1) return legs[0] < MIN_LEG_KM ? 'loop' : null;
  return legs.reduce((a, km) => a + km, 0) / legs.length < MIN_LEG_KM ? 'laps' : null;
}
