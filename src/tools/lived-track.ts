/**
 * The steady stretches of a recorded track: five minutes on one course at one speed, long enough for
 * a phone's error to weigh little (10 m over 800 m), short enough to fit between two tacks.
 */
import { positionAt, TRACK_GAP_MS } from '../race/analysis';
import { bearingOf, MS_PER_KN, norm, toLocal } from '../race/plane';
import type { LatLon } from './geo';
import type { TrackPoint } from './logbook';
import { angleDiff } from './nav-math';

const MIN = 60_000;
const STEP_MS = 30_000;
/** Steps measured, after two left to the boat to get her speed back from a turn. */
const MEASURED = 10;
const SETTLING = 2;
/** Helm and waves move the course of half a minute by less than this; a turn moves it more. */
const STEADY_DEG = 12;
/** A gust or a wave: a quarter. More is a manoeuvre, a sail change, a stop or the engine starting. */
const STEADY_SPEED = 0.25;
/** Slower than this she is stopped, hove to or drifting, and a phone's course means little. */
const MOVING_KN = 1.5;
/** The way out of the harbour and back is made under engine. */
const HARBOUR_MS = 10 * MIN;
/** Two outings: longer than a stop for lunch, shorter than a night. */
export const OUTING_GAP_MS = 6 * 60 * MIN;

export interface Stretch extends LatLon {
  /** Middle of the stretch, ms. */
  t: number;
  /** Seconds. */
  s: number;
  /** Over the ground. */
  kn: number;
  cog: number;
}

interface Step {
  from: number;
  a: LatLon;
  b: LatLon;
  kn: number;
  cog: number;
}

/** The track in half minutes; nothing across a hole. */
function steps(points: TrackPoint[]): Step[] {
  const out: Step[] = [];
  let start = 0;
  for (let i = 1; i <= points.length; i++) {
    if (i < points.length && points[i].t - points[i - 1].t <= TRACK_GAP_MS) continue;
    const piece = points.slice(start, i);
    start = i;
    let a: LatLon = piece[0];
    for (let t = piece[0].t + STEP_MS; t <= piece[piece.length - 1].t; t += STEP_MS) {
      const b = positionAt(piece, t)!;
      const v = toLocal(a, b);
      out.push({ from: t - STEP_MS, a, b, kn: norm(v) / (STEP_MS / 1000) / MS_PER_KN, cog: bearingOf(v) });
      a = b;
    }
  }
  return out;
}

/** The half minutes under way of each outing, less the harbour at both ends. */
function outings(all: Step[]): Step[][] {
  const groups: Step[][] = [];
  let last = -Infinity;
  for (const s of all) {
    if (s.kn < MOVING_KN) continue;
    if (s.from - last > OUTING_GAP_MS) groups.push([]);
    groups[groups.length - 1].push(s);
    last = s.from;
  }
  return groups.map((g) => g.filter((s) => s.from >= g[0].from + HARBOUR_MS && s.from + STEP_MS <= g[g.length - 1].from + STEP_MS - HARBOUR_MS));
}

export function steadyStretches(points: TrackPoint[]): Stretch[] {
  const out: Stretch[] = [];
  const window = SETTLING + MEASURED;
  for (const g of outings(steps(points))) {
    for (let i = 0; i + window <= g.length; ) {
      const w = g.slice(i, i + window);
      const m = w.slice(SETTLING);
      const v = toLocal(m[0].a, m[MEASURED - 1].b);
      const s = (MEASURED * STEP_MS) / 1000;
      const kn = norm(v) / s / MS_PER_KN;
      const cog = bearingOf(v);
      const whole = w[window - 1].from - w[0].from === (window - 1) * STEP_MS;
      if (whole && kn >= MOVING_KN && w.every((x) => Math.abs(angleDiff(x.cog, cog)) <= STEADY_DEG) && m.every((x) => Math.abs(x.kn - kn) <= STEADY_SPEED * kn)) {
        const at = m[MEASURED / 2].a;
        out.push({ t: m[0].from + (s * 1000) / 2, s, kn, cog, lat: at.lat, lon: at.lon });
        // What was just measured is the settling time of the next stretch
        i += MEASURED;
      } else i++;
    }
  }
  return out;
}
