/**
 * The race as sailed against the best the boat's polar allowed in the forecast wind. Each leg's gap
 * is split in three that add up to it: the route (what a boat at polar speed loses on this track),
 * the manoeuvres made beyond those of the ideal route, and the speed (what is left). Done three
 * times, with the forecast wind and a little less or more, since that error weighs more than any
 * decimal of the answer. Pure, the route search given from outside.
 */
import { angleDiff } from '../nav-math';
import { haversine, KM_PER_NM, type LatLon } from '../geo';
import type { TrackPoint } from '../logbook';
import { adjustPolar, sailSpeed, type Polar, type SailSettings } from '../polars';
import { groundAlongKn, type CurrentFn } from '../routing/current';
import type { IsochroneError, IsochroneResult, RoutePoint } from '../routing/isochrone';
import type { WindFn } from '../routing/wind';
import { cross, norm, toLocal } from '../../race/plane';
import { placeAt, steps, turns, wayOf, type Step, type Way } from './track';

const MIN = 60_000;
/** How far a forecast wind is commonly from the wind on the water, knots. */
export const WIND_ERROR_KN = 1.5;
/** Under this mean wind, such an error is a third of the wind. */
export const CALM_KN = 5;
/** Below, the figure says nothing: the sum of a phone's and a model's errors. */
export const NOISE_MS = 3 * MIN;
/** A minute never counts for more than this many at polar speed: the wind there was not the forecast one. */
const MAX_STRETCH = 2;
const MIN_POLAR_KN = 0.3;

/* ------------------------------------------------------------------ the ideal route */

export type SearchLeg = (from: LatLon, to: LatLon, departureMs: number, stepMs: number, maxMs: number) => Promise<IsochroneResult>;
export interface IdealLeg {
  path: RoutePoint[];
  ms: number;
  turns: number;
}
export type Ideal = { ok: true; legs: IdealLeg[]; path: RoutePoint[]; ms: number } | { ok: false; error: IsochroneError };

/** Isochrones a dozen to the leg, on steps that can be halved twice. */
export function searchStep(km: number): number {
  const est = (km / KM_PER_NM / 5) * 60;
  return ([4, 8, 16].find((m) => est / m <= 14) ?? 32) * MIN;
}

/** One leg after the other, each leaving when the one before arrives. */
export async function idealRoute(places: LatLon[], departureMs: number, maxMs: number, search: SearchLeg): Promise<Ideal> {
  const legs: IdealLeg[] = [];
  const path: RoutePoint[] = [];
  let t = departureMs;
  for (let i = 1; i < places.length; i++) {
    const r = await search(places[i - 1], places[i], t, searchStep(haversine(places[i - 1], places[i])), maxMs);
    if (!r.ok) return { ok: false, error: r.error };
    legs.push({ path: r.path, ms: r.etaMs - t, turns: r.tacks + r.gybes });
    path.push(...(i > 1 ? r.path.slice(1) : r.path));
    t = r.etaMs;
  }
  return { ok: true, legs, path, ms: t - departureMs };
}

/* ------------------------------------------------------------------ the track at polar speed */

export interface Boat {
  polar: Polar;
  sail: SailSettings;
}
interface Paced extends Step {
  /** Speed over the ground the polar gives on this course, knots; null where it cannot tell. */
  polarKn: number | null;
  /** What this minute lost against it, ms. */
  lostMs: number;
  twsKn: number;
  twa: number;
}

function paced(all: Step[], { polar, sail }: Boat, wind: WindFn, current: CurrentFn): Paced[] {
  const table = adjustPolar(polar, sail.minTwa);
  return all.map((s) => {
    const w = wind(s.a, s.t);
    const twa = w ? angleDiff(s.cog, w.twd) : 0;
    const kn = w ? groundAlongKn(sailSpeed(table, twa, w.twsKn, sail).alongKn, s.cog, current(s.a, s.t)) : 0;
    const known = w !== null && kn >= MIN_POLAR_KN;
    const needMs = known ? (s.km / KM_PER_NM / kn) * 3_600_000 : s.dt;
    return { ...s, polarKn: known ? kn : null, lostMs: s.dt - Math.min(needMs, MAX_STRETCH * s.dt), twsKn: w?.twsKn ?? 0, twa };
  });
}

/* ------------------------------------------------------------------ the gap */

export type Cause = 'route' | 'speed' | 'turns';
export type Parts = Record<Cause, number>;

export interface LegGap {
  /** 0 is the first leg. */
  leg: number;
  from: number;
  to: number;
  actualMs: number;
  idealMs: number;
  parts: Parts;
  way: Way;
  turns: number;
  idealTurns: number;
  /** Farthest she was from the ideal route, across the leg; the side is hers, looking at the next mark. */
  apart: { km: number; side: 'left' | 'right' } | null;
}

/** Where most of a loss was made. */
export interface Finding {
  leg: number;
  cause: Cause;
  ms: number;
  from: number;
  to: number;
  way: Way;
  /** Still a loss with a weaker wind. */
  sure: boolean;
  /** Mean speeds and wind there, knots, for a loss of speed. */
  kn?: number;
  polarKn?: number;
  twsKn?: number;
}

export interface Comparison {
  actualMs: number;
  idealMs: number;
  gapMs: number;
  /** The gap with a weaker and a stronger wind; null where the boat would not have got round. */
  range: [number | null, number | null];
  verdict: 'lost' | 'level' | 'faster';
  parts: Parts;
  legs: LegGap[];
  findings: Finding[];
  turns: number;
  idealTurns: number;
}

export interface Conditions {
  wind: WindFn;
  ideal: Extract<Ideal, { ok: true }>;
}
export interface CompareInput {
  points: TrackPoint[];
  /** Start, marks and finish: when she was at each. */
  times: number[];
  boat: Boat;
  current: CurrentFn;
  forecast: Conditions;
  weaker: Conditions | null;
  stronger: Conditions | null;
}

const APART_BINS = 12;
const SIDE_KM = 0.2 * KM_PER_NM;

/** Signed distance to the straight line of the leg (right of it positive) at shares of the way along it. */
function offsets(path: LatLon[], a: LatLon, b: LatLon): (number | null)[] {
  const axis = toLocal(a, b);
  const length = norm(axis);
  const at: (number | null)[] = Array.from({ length: APART_BINS }, () => null);
  for (let i = 1; i < path.length; i++) {
    const [p, q] = [toLocal(a, path[i - 1]), toLocal(a, path[i])];
    const along = (v: typeof p) => (v.x * axis.x + v.y * axis.y) / length / length;
    const [u, v] = [along(p), along(q)];
    for (let k = 0; k < APART_BINS; k++) {
      const x = (k + 0.5) / APART_BINS;
      if (at[k] !== null || (u - x) * (v - x) > 0 || u === v) continue;
      const f = (x - u) / (v - u);
      at[k] = cross({ x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f }, axis) / length / 1000;
    }
  }
  return at;
}

function apart(mine: LatLon[], ideal: LatLon[]): LegGap['apart'] {
  const [a, b] = [mine[0], mine[mine.length - 1]];
  const [m, o] = [offsets(mine, a, b), offsets(ideal, a, b)];
  const d = m.map((x, k) => (x === null || o[k] === null ? 0 : x - o[k]!)).reduce((x, y) => (Math.abs(y) > Math.abs(x) ? y : x), 0);
  return Math.abs(d) < SIDE_KM ? null : { km: Math.abs(d), side: d > 0 ? 'right' : 'left' };
}

interface Leg {
  gap: LegGap;
  minutes: Paced[];
}

function measure(i: CompareInput, c: Conditions): Leg[] {
  const all = steps(i.points, i.times[0], i.times[i.times.length - 1]);
  // Her manoeuvres are read once, with the wind of the forecast
  const made = turns(all, i.forecast.wind);
  return i.times.slice(1).map((to, leg) => {
    const from = i.times[leg];
    const minutes = paced(steps(i.points, from, to), i.boat, c.wind, i.current);
    const ideal = c.ideal.legs[leg];
    const n = made.filter((t) => t > from && t < to).length;
    const lossMs = (wayOfLeg(minutes) === 'run' ? i.boat.sail.gybeLossS : i.boat.sail.tackLossS) * 1000;
    const speed = minutes.reduce((a, s) => a + s.lostMs, 0);
    const extra = (n - ideal.turns) * lossMs;
    const mine = [placeAt(i.points, from), ...minutes.map((s) => s.b)];
    return {
      minutes,
      gap: {
        leg, from, to, actualMs: to - from, idealMs: ideal.ms, way: wayOfLeg(minutes), turns: n, idealTurns: ideal.turns,
        // At polar speed on her track a turn costs nothing: hers slowed her down, those of the ideal route are in its time
        parts: { speed: speed - n * lossMs, turns: extra, route: to - from - speed - ideal.ms + ideal.turns * lossMs },
        apart: apart(mine, ideal.path)
      }
    };
  });
}

/** The way most of a leg was sailed. */
function wayOfLeg(minutes: Paced[]): Way {
  const n = { beat: 0, reach: 0, run: 0 };
  for (const s of minutes) n[wayOf(s.twa)]++;
  return (Object.keys(n) as Way[]).reduce((a, b) => (n[b] > n[a] ? b : a));
}

const MIN_FINDING_MS = 2 * MIN;
const MAX_FINDINGS = 3;
const FINDING_SHARE = 0.1;
/** A moment is told apart from its leg when this share of the loss lies in at most a third of it. */
const MOMENT_SHARE = 0.6;
const MOMENT_FROM_MS = 45 * MIN;
const MOMENT_MIN = 10;

const lost = (m: Paced[]) => m.reduce((a, s) => a + s.lostMs, 0);

/** The stretch of a long leg where most of its speed was lost, as indexes; the whole leg otherwise. */
function moment(m: Paced[]): [number, number] {
  const whole: [number, number] = [0, m.length];
  if (m.length * MIN < MOMENT_FROM_MS) return whole;
  const total = lost(m);
  let best = whole;
  let most = MOMENT_SHARE * total;
  for (let n = MOMENT_MIN; n <= m.length / 3; n += 5) {
    for (let i = 0; i + n <= m.length; i++) {
      const v = lost(m.slice(i, i + n));
      // A longer stretch must bring clearly more
      if (v > most) [best, most] = [[i, i + n], v * 1.1];
    }
  }
  return best;
}

function findingsOf(legs: Leg[], weaker: Leg[] | null): Finding[] {
  const out: Finding[] = [];
  legs.forEach(({ gap, minutes }, k) => {
    const low = weaker?.[k];
    for (const cause of ['route', 'speed', 'turns'] as const) {
      // What one cause lost and another made up on the same leg is an error of the wind, not a loss
      let ms = Math.min(gap.parts[cause], gap.actualMs - gap.idealMs);
      if (ms < MIN_FINDING_MS) continue;
      const base = { leg: gap.leg, cause, way: gap.way };
      if (cause !== 'speed') {
        out.push({ ...base, ms, from: gap.from, to: gap.to, sure: !!low && low.gap.parts[cause] > 0 });
        continue;
      }
      const [i, j] = moment(minutes);
      const part = minutes.slice(i, j);
      const known = part.filter((s) => s.polarKn !== null);
      const hours = part.reduce((a, s) => a + s.dt, 0);
      const mean = (f: (s: Paced) => number) => known.reduce((a, s) => a + f(s), 0) / (known.length || 1);
      const whole = j - i === minutes.length;
      ms = whole ? ms : Math.min(ms, lost(part));
      out.push({ ...base, ms, from: part[0].t, to: part[0].t + hours, way: wayOfLeg(part), sure: !!low && (whole ? low.gap.parts.speed : lost(low.minutes.slice(i, j))) > 0, kn: mean((s) => s.kn), polarKn: mean((s) => s.polarKn!), twsKn: mean((s) => s.twsKn) });
    }
  });
  return out;
}

export function compare(i: CompareInput): Comparison {
  const legs = measure(i, i.forecast);
  const actualMs = i.times[i.times.length - 1] - i.times[0];
  const { ms: idealMs } = i.forecast.ideal;
  const gapMs = actualMs - idealMs;
  const gapOf = (c: Conditions | null) => (c ? actualMs - c.ideal.ms : null);
  const range: Comparison['range'] = [gapOf(i.weaker), gapOf(i.stronger)];
  // In a wind a little weaker the ideal route would have taken as long as she did: nothing is proved
  const verdict = gapMs < -NOISE_MS ? 'faster' : gapMs < NOISE_MS || range[0] === null || range[0] <= 0 ? 'level' : 'lost';
  const least = Math.max(MIN_FINDING_MS, FINDING_SHARE * gapMs);
  const findings = verdict === 'faster' ? [] : findingsOf(legs, i.weaker && measure(i, i.weaker)).filter((f) => f.ms >= least && (verdict === 'lost' || f.sure));
  const sum = (f: (g: LegGap) => number) => legs.reduce((a, l) => a + f(l.gap), 0);
  return {
    actualMs, idealMs, gapMs, range, verdict,
    parts: { route: sum((g) => g.parts.route), speed: sum((g) => g.parts.speed), turns: sum((g) => g.parts.turns) },
    legs: legs.map((l) => l.gap),
    findings: findings.sort((a, b) => Number(b.sure) - Number(a.sure) || b.ms - a.ms).slice(0, MAX_FINDINGS),
    turns: sum((g) => g.turns),
    idealTurns: sum((g) => g.idealTurns)
  };
}

/** Mean forecast wind along the track, knots; null when an hour of it is not known. */
export function meanWind(all: Step[], wind: WindFn): number | null {
  const v = all.map((s) => wind(s.a, s.t)?.twsKn);
  return v.length && v.every((x) => x !== undefined) ? v.reduce((a, x) => a + x!, 0) / v.length : null;
}

