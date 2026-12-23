/**
 * Several boats after the race: when each one passed each mark, read from its track alone, then the
 * order and the gaps. A track says nothing of the rules: no side of the mark, no penalty.
 */
import type { LatLon } from '../tools/geo';
import type { TrackPoint } from '../tools/logbook';
import { compareAt, TRACK_GAP_MS } from './analysis';
import { hasTwoEnds, markTarget, type Course } from './course';
import { distanceM, toLocal } from './plane';

/** Ten boats with ours: beyond that neither the map nor the table can be read. */
export const MAX_RIVALS = 9;

/**
 * The three colours that stay apart from each other and from our orange for every kind of sight, by
 * day and by night, times three kinds of line. The number on each boat says it again.
 */
const COLOURS = ['--series-1', '--series-6', '--series-7'];
export const LINES = ['solid', 'dashed', 'dotted'] as const;
export interface BoatStyle {
  token: string;
  line: (typeof LINES)[number];
}
export const boatStyle = (i: number): BoatStyle => ({ token: COLOURS[i % 3], line: LINES[Math.floor(i / 3) % 3] });

/** Marks are placed roughly and boats leave them room: closer than this she was there. */
export const NEAR_M = 60;
/** Between the two ends of a gate or of the finish there is nothing to guess: only the GPS error. */
const THROUGH_M = 12;
/** No club boat makes good more than this over a whole leg, m/s: sooner than that it was another passage. */
const TOP_MS = 10;

type P = { x: number; y: number };

/** Nearest approach of the way a→b to the mark c–d (a single point when c = d): how close, and how far along. */
function approach(a: P, b: P, c: P, d: P): { m: number; f: number } {
  const cross = (u: P, v: P) => u.x * v.y - u.y * v.x;
  const minus = (u: P, v: P): P => ({ x: u.x - v.x, y: u.y - v.y });
  const along = (p: P, from: P, to: P) => {
    const v = minus(to, from);
    const w = minus(p, from);
    const l = v.x ** 2 + v.y ** 2;
    const f = l > 0 ? Math.min(1, Math.max(0, (w.x * v.x + w.y * v.y) / l)) : 0;
    return { f, m: Math.hypot(w.x - f * v.x, w.y - f * v.y) };
  };
  const ab = minus(b, a);
  const cd = minus(d, c);
  const den = cross(ab, cd);
  if (den !== 0) {
    const f = cross(minus(c, a), cd) / den;
    const g = cross(minus(c, a), ab) / den;
    if (f >= 0 && f <= 1 && g >= 0 && g <= 1) return { m: 0, f };
  }
  return [along(c, a, b), along(d, a, b), { m: along(a, c, d).m, f: 0 }, { m: along(b, c, d).m, f: 1 }].reduce((x, y) => (y.m < x.m ? y : x));
}

/** Each time she came within reach of a mark: the moment she was nearest. */
function visits(points: TrackPoint[], c: LatLon, d: LatLon, reachM: number): number[] {
  const out: number[] = [];
  const far = toLocal(c, d);
  let nearest = Infinity;
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]];
    const near = q.t - p.t <= TRACK_GAP_MS ? approach(toLocal(c, p), toLocal(c, q), { x: 0, y: 0 }, far) : { m: Infinity, f: 0 };
    if (near.m > reachM) nearest = Infinity;
    else {
      if (nearest === Infinity) out.push(0);
      if (near.m < nearest) {
        nearest = near.m;
        out[out.length - 1] = p.t + (q.t - p.t) * near.f;
      }
    }
  }
  return out;
}

/** First crossing of the line towards the first mark: a boat over early comes back through it the other way. */
function startOf(points: TrackPoint[], { pin, committee }: { pin: LatLon; committee: LatLon }, first: LatLon | null): number | null {
  const end = toLocal(pin, committee);
  const side = (p: LatLon) => {
    const v = toLocal(pin, p);
    return Math.sign(end.x * v.y - end.y * v.x);
  };
  const beyond = first && side(first);
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]];
    if (q.t - p.t > TRACK_GAP_MS || (beyond && (side(q) !== beyond || side(p) === beyond))) continue;
    const near = approach(toLocal(pin, p), toLocal(pin, q), { x: 0, y: 0 }, end);
    if (near.m === 0) return p.t + (q.t - p.t) * near.f;
  }
  return null;
}

/**
 * Times at the start and at each mark, null where she was not seen. Marks are rounded several times
 * and a boat may pass one far off: the chain that explains the most marks in order is kept, so one
 * mark missed does not shift the next ones.
 */
export function passages(points: TrackPoint[], course: Course, line: { pin: LatLon; committee: LatLon } | null, gunAt: number | null): (number | null)[] {
  const none = course.marks.map((): number | null => null);
  if (points.length < 2) return [null, ...none];
  const start = line && gunAt !== null ? startOf(points.filter((p) => p.t >= gunAt), line, course.marks.map(markTarget).find((p) => p !== null) ?? null) : null;

  interface Step {
    mark: number;
    t: number;
    /** Way from the start to here, metres. */
    way: number;
    count: number;
    before: Step | null;
  }
  const from: Step = { mark: -1, t: start ?? Math.max(points[0].t, gunAt ?? -Infinity), way: 0, count: 0, before: null };
  const steps = [from];
  let place = line ? markTarget({ id: '', kind: 'gate', side: 'port', at: line.pin, at2: line.committee }) : null;
  let way = 0;
  course.marks.forEach((m, mark) => {
    const target = markTarget(m);
    if (!target || !m.at) return;
    if (place) way += distanceM(place, target);
    place = target;
    const two = hasTwoEnds(m.kind) && m.at2;
    const found = visits(points, m.at, two ? m.at2! : m.at, two ? THROUGH_M : NEAR_M);
    // Looked up before any is added: a chain takes each mark once
    const known = [...steps];
    for (const t of found) {
      const before = known.filter((s) => s.t < t && t - s.t >= ((way - s.way) / TOP_MS) * 1000).reduce<Step | null>((a, s) => (!a || s.count >= a.count ? s : a), null);
      if (before) steps.push({ mark, t, way, count: before.count + 1, before });
    }
  });
  let last: Step | null = steps.reduce((a, s) => (s.count > a.count || (s.count === a.count && s.t < a.t) ? s : a));
  const out = [start, ...none];
  for (; last && last.mark >= 0; last = last.before) out[last.mark + 1] = last.t;
  return out;
}

export interface Standing {
  rank: number;
  /** Behind the first boat there. */
  gapS: number;
}

/** For each boat, its place at each mark among those seen there. */
export function standings(boats: (number | null)[][]): (Standing | null)[][] {
  return boats.map((times) =>
    times.map((t, k) => {
      if (t === null) return null;
      const all = boats.map((b) => b[k]).filter((x): x is number => x !== null);
      return { rank: 1 + all.filter((x) => x < t).length, gapS: (t - Math.min(...all)) / 1000 };
    })
  );
}

export interface FleetBoat {
  points: TrackPoint[];
  passed: (number | null)[];
}

/** How far `a` is ahead of `b`: on the same leg in metres along `axisDeg`, else in marks. Null when one is not sailing then. */
export function gapAt(a: FleetBoat, b: FleetBoat, t: number, axisDeg: number): { marks: number; aheadM: number; apartM: number } | null {
  const c = compareAt(a.points, b.points, t, axisDeg);
  if (!c) return null;
  const leg = (x: FleetBoat) => x.passed.reduce<number>((n, p, i) => (i > 0 && p !== null && p <= t ? i : n), 0);
  return { ...c, marks: leg(a) - leg(b) };
}
