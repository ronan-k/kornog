/**
 * « Rentrer avant »: the last moment to turn round and still be home by a given time. The boat goes
 * on along its route at the pace of its arrival (or on its course at its present speed), then sails the same line back and the way
 * home, with its polar, the forecast wind and the stream, by the engine of the route planner. The
 * first moment that fails ends the search: a later one may work on paper (a calm that passes), but a
 * sailor cannot be told to leave in it.
 */
import { bearing, destination, haversine, KM_PER_NM, type LatLon } from './geo';
import type { Polar, SailSettings } from './polars';
import type { CurrentFn } from './routing/current';
import { trackNodes } from './routing/passages';
import { timeStepRoute, type TimeStepResult, type TrackPoint } from './routing/timestep';
import type { WindFn } from './routing/wind';

const MIN = 60_000;
const HOUR = 60 * MIN;
const STEP_MS = 10 * MIN;
/** A return longer than this past the deadline is not looked at. */
const MAX_LATE_MS = 24 * HOUR;

export type TurnBackFail = 'no-wind' | 'calm' | 'current' | 'horizon';

export interface TurnBackInput {
  now: number;
  /** Where the boat goes from here: first point here. One point: it stays. */
  out: LatLon[];
  /** The way home from here: first point here, last point home. */
  home: LatLon[];
  /** Speed over the ground on the way out. */
  speedKn: number;
  deadlineMs: number;
  marginMs: number;
  polar: Polar;
  sail: SailSettings;
  /** The distance it is given runs along `lineBack(out, home)`. */
  wind: WindFn;
  current?: CurrentFn;
  /** Gust at a distance along the same line, knots; null where it is not known. */
  gust?: (distKm: number, tMs: number) => number | null;
}

/** The strongest wind of a way back, knots. */
export interface Blow {
  windKn: number;
  gustKn: number | null;
  /** The gusts of part of the way are not known. */
  gustGap: boolean;
}

/** Where the stream of the way back is not known, and was therefore counted as none. */
type StreamGap = 'none' | 'part' | 'all';

export type TurnBackResult =
  | {
      ok: true;
      /** Last moment that keeps the margin. */
      leaveMs: number;
      /** Last moment of all. */
      limitMs: number;
      /** Arrival home when leaving at `leaveMs`, and the way it takes. */
      etaMs: number;
      back: LatLon[];
      track: { distKm: number; tMs: number }[];
      /** What stops the search, when it is not the hour. */
      because: TurnBackFail | null;
      streamGap?: StreamGap;
      blow?: Blow;
    }
  | { ok: false; kind: 'margin' | 'late'; etaMs: number; blow?: Blow; streamGap?: StreamGap }
  | { ok: false; kind: TurnBackFail; message: string };

/** The whole line sailed back: from the far end of the way out, by here, to home. */
export const lineBack = (out: LatLon[], home: LatLon[]): LatLon[] => [...out.slice(1).reverse(), ...home];

/** What comes of a line before `km`. */
export function before(line: LatLon[], km: number): LatLon[] {
  const total = length(line);
  return km >= total ? line : after([...line].reverse(), total - km).reverse();
}

/** What is left of a line after `km`. */
export function after(line: LatLon[], km: number): LatLon[] {
  let left = km;
  for (let i = 1; i < line.length; i++) {
    const leg = haversine(line[i - 1], line[i]);
    if (left < leg) return [left > 0 ? destination(line[i - 1], bearing(line[i - 1], line[i]), left) : line[i - 1], ...line.slice(i)];
    left -= leg;
  }
  return line.slice(-1);
}

export const length = (line: LatLon[]) => line.slice(1).reduce((km, p, i) => km + haversine(line[i], p), 0);

export function turnBack(o: TurnBackInput): TurnBackResult {
  const line = lineBack(o.out, o.home);
  const outKm = length(o.out);
  const back = (leaveMs: number) => {
    const gone = Math.min(outKm, (o.speedKn * KM_PER_NM * (leaveMs - o.now)) / HOUR);
    const from = outKm - gone;
    const points = after(line, from);
    const r = timeStepRoute({ points, departureMs: leaveMs, polar: o.polar, efficiency: o.sail.efficiency, settings: o.sail, wind: (p, t, km = 0) => o.wind(p, t, from + km), current: o.current, stepMs: STEP_MS, maxMs: Math.max(HOUR, o.deadlineMs - leaveMs) + MAX_LATE_MS });
    return { r, points, from };
  };
  const blow = (r: Extract<TimeStepResult, { ok: true }>, from: number): Blow => {
    const windKn = Math.max(0, ...r.legs.map((l) => l.maxTws.kn));
    const gusts = r.track.map((p) => o.gust?.(from + p.distKm, p.tMs) ?? null);
    const known = gusts.filter((g) => g !== null);
    // A gust under the mean wind is a flaw of the data
    return { windKn, gustKn: known.length ? Math.max(windKn, ...known) : null, gustGap: known.length < gusts.length };
  };

  /** Without a stream there, the engine counts slack water: that must be said. */
  const streamGap = (track: TrackPoint[], points: LatLon[]): StreamGap => {
    const nodes = trackNodes(points, track);
    const unknown = nodes.filter((n) => !o.current?.(n, n.tMs)).length;
    return unknown === 0 ? 'none' : unknown === nodes.length ? 'all' : 'part';
  };

  const now = back(o.now);
  const first = now.r;
  if (!first.ok) return { ok: false, kind: first.error.kind, message: first.error.message };
  if (first.etaMs > o.deadlineMs) return { ok: false, kind: 'late', etaMs: first.etaMs, blow: blow(first, now.from), streamGap: streamGap(first.track, now.points) };
  if (first.etaMs > o.deadlineMs - o.marginMs) return { ok: false, kind: 'margin', etaMs: first.etaMs, blow: blow(first, now.from), streamGap: streamGap(first.track, now.points) };

  /** Last minute from which home is reached by `byMs`, and why a later one is not good. */
  const last = (byMs: number, from: number): { at: number; because: TurnBackFail | null } => {
    const good = (t: number) => {
      const { r } = back(t);
      return r.ok && r.etaMs <= byMs;
    };
    let a = from;
    let b = from + STEP_MS;
    while (good(b)) {
      a = b;
      b += STEP_MS;
    }
    while (b - a > MIN) {
      const m = (a + b) / 2;
      if (good(m)) a = m;
      else b = m;
    }
    const { r } = back(b);
    return { at: a, because: r.ok ? null : r.error.kind };
  };
  const safe = last(o.deadlineMs - o.marginMs, o.now);
  const limit = last(o.deadlineMs, safe.at);
  const { r, points, from } = back(safe.at);
  if (!r.ok) return { ok: false, kind: r.error.kind, message: r.error.message };
  return { ok: true, leaveMs: safe.at, limitMs: limit.at, etaMs: r.etaMs, back: points, track: r.track, because: safe.because, streamGap: streamGap(r.track, points), blow: blow(r, from) };
}

/** The next time the clock of a place shows « 17:30 », ms; null when it is not an hour. */
export function nextWallTime(hhmm: string, now: number, tz: string): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  /** What the clock there shows, read as if it were UTC. */
  const wall = (ms: number) => {
    const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const today = new Date(wall(now));
  for (const day of [0, 1, 2]) {
    const want = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + day, Number(m[1]), Number(m[2]));
    // Twice: the offset at the first guess may be that of before a change of hour
    let t = want - (wall(now) - Math.floor(now / 1000) * 1000);
    t += want - wall(t);
    if (t > now) return t;
  }
  return null;
}
