/**
 * Laylines over the ground. Each tack is a velocity: the boat through the water plus the current.
 * Reaching the mark on two tacks is then two unknown times, which a 2×2 system gives directly;
 * the same maths serves the gybes of a run.
 */
import type { LatLon } from '../tools/geo';
import { add, bearingOf, cross, MS_PER_KN, norm, norm360, polar, toLocal, type Vec } from './plane';
import type { Tack } from './wind';

/** Same shape as the routing's current: knots, and where it flows to. */
export interface Current {
  kn: number;
  to: number;
}

export interface SailedAngles {
  twd: number;
  /** True wind angle sailed on both tacks, degrees (over 90 for gybes). */
  angle: number;
  /** Boat speed through the water at that angle, knots. */
  speedKn: number;
  current: Current | null;
}

export interface LaylineInput extends SailedAngles {
  boat: LatLon;
  mark: LatLon;
}

export interface TackLeg {
  /** Course and speed over the ground on this tack. */
  cog: number;
  sogKn: number;
  /** Time to spend on this tack before the mark; negative when the mark is laid without it. */
  timeS: number;
  distM: number;
}

export interface LaylineSolution {
  starboard: TackLeg;
  port: TackLeg;
  /** The tack with the most left to sail; null when they are within 10 %. */
  favoured: Tack | null;
}

const other = (t: Tack): Tack => (t === 'starboard' ? 'port' : 'starboard');

/** Heading that puts the wind at `angle` on this tack. */
export const tackHeading = (tack: Tack, twd: number, angle: number): number => norm360(tack === 'starboard' ? twd - angle : twd + angle);

/** Velocity over the ground on a tack, m/s. */
export function ground(tack: Tack, s: SailedAngles): Vec {
  const water = polar(tackHeading(tack, s.twd, s.angle), s.speedKn * MS_PER_KN);
  return s.current ? add(water, polar(s.current.to, s.current.kn * MS_PER_KN)) : water;
}

/** The two tacks to the mark, or null when it cannot be reached (no speed, or a foul current too strong). */
export function solveLaylines(i: LaylineInput): LaylineSolution | null {
  const vs = ground('starboard', i);
  const vp = ground('port', i);
  const to = toLocal(i.boat, i.mark);
  const det = cross(vs, vp);
  if (Math.abs(det) < 1e-6) return null;
  const ts = cross(to, vp) / det;
  const tp = cross(vs, to) / det;
  if (ts <= 0 && tp <= 0) return null;
  const leg = (v: Vec, timeS: number): TackLeg => ({ cog: bearingOf(v), sogKn: norm(v) / MS_PER_KN, timeS, distM: norm(v) * timeS });
  const even = ts > 0 && tp > 0 && Math.abs(ts - tp) <= 0.1 * Math.max(ts, tp);
  return { starboard: leg(vs, ts), port: leg(vp, tp), favoured: even ? null : ts > tp ? 'starboard' : 'port' };
}

/** Bearings of the two laylines seen from the mark (where boats come from). */
export const laylineBearings = (s: SailedAngles): Record<Tack, number> => ({
  starboard: norm360(bearingOf(ground('starboard', s)) + 180),
  port: norm360(bearingOf(ground('port', s)) + 180)
});

export interface ToLayline {
  /** « fetching »: the mark is laid on this tack. « past »: the other tack lays it, with margin to spare. */
  state: 'before' | 'fetching' | 'past';
  timeS: number;
  distM: number;
  /** Range from what is not known for sure; `maxS` is null when one side of it never reaches the layline. */
  minS: number;
  maxS: number | null;
}

/**
 * Time and distance to the layline on the tack being sailed, with its range: `doubt` is the error of
 * the wind in degrees, or the other cases that cannot be told from this one.
 */
export function timeToLayline(i: LaylineInput, tack: Tack, doubt: number | LaylineInput[]): ToLayline | null {
  const s = solveLaylines(i);
  if (!s) return null;
  const mine = s[tack];
  const rest = s[other(tack)];
  if (rest.timeS <= 0) return { state: 'fetching', timeS: 0, distM: 0, minS: 0, maxS: 0 };
  if (mine.timeS <= 0) return { state: 'past', timeS: 0, distM: 0, minS: 0, maxS: 0 };
  const cases = typeof doubt === 'number' ? [-doubt, doubt].map((d) => ({ ...i, twd: norm360(i.twd + d) })) : doubt;
  const swung = cases.map((c) => solveLaylines(c)?.[tack].timeS ?? null);
  const known = [mine.timeS, ...swung.filter((t): t is number => t !== null)].map((t) => Math.max(0, t));
  return { state: 'before', timeS: mine.timeS, distM: mine.distM, minS: Math.min(...known), maxS: swung.includes(null) ? null : Math.max(...known) };
}
