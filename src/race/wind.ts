/** Wind on the course: true direction from the two close-hauled tacks, and its shifts. Pure maths. */
import { deg, rad } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import { norm360 } from './plane';

export type Tack = 'starboard' | 'port';

/** Between two close-hauled tacks: tighter or wider than this is not beating. */
export const MIN_TACKING_ANGLE = 50;
export const MAX_TACKING_ANGLE = 130;

/** Tack of a heading: starboard when the wind comes over the right side. */
export const tackOf = (heading: number, twd: number): Tack => (angleDiff(heading, twd) >= 0 ? 'starboard' : 'port');

export interface TackWind {
  twd: number;
  /** Angle between the two tacks, degrees. */
  angle: number;
  /** Heading that was on starboard tack, and the one on port tack. */
  starboard: number;
  port: number;
}

/** True wind direction: the bisector of the two close-hauled headings, in any order. */
export function twdFromTacks(a: number, b: number): TackWind | null {
  const d = angleDiff(a, b);
  const angle = Math.abs(d);
  if (angle < MIN_TACKING_ANGLE || angle > MAX_TACKING_ANGLE) return null;
  const [starboard, port] = d > 0 ? [a, b] : [b, a];
  return { twd: norm360(a + d / 2), angle, starboard: norm360(starboard), port: norm360(port) };
}

/** Wind direction from one close-hauled heading, when the tacking half-angle is known. */
export const twdFromHeading = (heading: number, tack: Tack, halfAngle: number): number => norm360(heading + (tack === 'starboard' ? halfAngle : -halfAngle));

export function meanDirection(dirs: number[]): number | null {
  let x = 0;
  let y = 0;
  for (const d of dirs) {
    x += Math.sin(rad(d));
    y += Math.cos(rad(d));
  }
  // Nothing to average, or directions that cancel out
  return Math.hypot(x, y) < 1e-9 ? null : norm360(deg(Math.atan2(x, y)));
}

/** Degrees the wind lifts this tack against the mean when beating; negative when it heads. */
export const liftDeg = (tack: Tack, twd: number, mean: number): number => angleDiff(mean, twd) * (tack === 'starboard' ? 1 : -1);

export interface ShiftStats {
  mean: number;
  /** Furthest left and furthest right directions seen. */
  left: number;
  right: number;
  rangeDeg: number;
  /** Least-squares rotation, degrees per hour, positive to the right; null under 10 minutes of data. */
  trendDegPerH: number | null;
}

/** The readings of this outing: `gapMs` without any, and what came before belongs to another race. */
export function sameOuting<T extends { t: number }>(log: T[], gapMs: number): T[] {
  let from = log.length - 1;
  while (from > 0 && log[from].t - log[from - 1].t <= gapMs) from--;
  return log.slice(Math.max(0, from));
}

const MIN_TREND_MS = 10 * 60_000;

export function shiftStats(log: { t: number; twd: number }[]): ShiftStats | null {
  const mean = meanDirection(log.map((e) => e.twd));
  if (mean === null) return null;
  const dev = log.map((e) => angleDiff(mean, e.twd));
  const lo = Math.min(...dev);
  const hi = Math.max(...dev);
  const times = log.map((e) => e.t);
  const t0 = times.reduce((s, t) => s + t, 0) / log.length;
  const d0 = dev.reduce((s, d) => s + d, 0) / dev.length;
  let num = 0;
  let den = 0;
  times.forEach((t, i) => {
    num += (t - t0) * (dev[i] - d0);
    den += (t - t0) ** 2;
  });
  const long = Math.max(...times) - Math.min(...times) >= MIN_TREND_MS;
  return { mean, left: norm360(mean + lo), right: norm360(mean + hi), rangeDeg: hi - lo, trendDegPerH: long && den > 0 ? (num / den) * 3_600_000 : null };
}
