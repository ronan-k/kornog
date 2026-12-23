/**
 * Where the bow was when the gun went, worked out between the fix before it and the fix after it.
 * What the boat did meanwhile was not seen: the error grows with the silence and with her speed.
 */
import type { LatLon } from '../tools/geo';
import { distanceM, fromLocal, MS_PER_KN, toLocal } from './plane';

/** A bow seen at a time, with the speed and the GPS radius of the fix. */
export interface BowFix {
  t: number;
  bow: LatLon;
  kn: number;
  acc: number;
}

/** What is told about the gun besides a boat clearly over or clearly behind. */
export type GunDoubt = { kind: 'line'; sigmaM: number } | { kind: 'unknown'; over: boolean };

/** A boat stops, gets going again or tacks in about this long: her speed can change by its whole value. */
const CHANGE_S = 5;
/** A boat hardly moving before the start may sheet in at any moment, knots. */
const LEAST_KN = 3;
/**
 * No position is worked out when it may be wrong by more than this, about the length of a club racer:
 * the answer would be « somewhere near the line », which is not knowing. In the middle of a silence that
 * is 15 s for a boat waiting, 10 s at 6 knots, 7 s at 12 knots; next to a fix, longer.
 */
const MAX_DRIFT_M = 8;
/** Flag X flies until every boat over is back, four minutes at most (RRS 29.1). */
export const FLAG_X_MS = 4 * 60_000;

/** Furthest she can have been from the straight line between two fixes, `a` seconds after one and `b` before the other. */
export function driftM(kn: number, a: number, b: number): number {
  return (Math.max(kn, LEAST_KN) * MS_PER_KN * a * b) / (2 * CHANGE_S);
}

/** A fix carried forward this many seconds no longer tells where she is. */
export const tooFar = (kn: number, s: number): boolean => driftM(kn, s, s) > MAX_DRIFT_M;

const seconds = (from: number, to: number) => (to - from) / 1000;
const fastest = (a: BowFix, b: BowFix) => Math.max(a.kn, b.kn, distanceM(a.bow, b.bow) / Math.max(seconds(a.t, b.t), 0.1) / MS_PER_KN);

/** The bow at `t`, between two fixes, and how far off it may be on top of the GPS; null when that is too far. */
export function bowAt(a: BowFix, b: BowFix, t: number): { bow: LatLon; kn: number; acc: number; driftM: number } | null {
  if (a.t > t || b.t < t || a.t === b.t) return null;
  const kn = fastest(a, b);
  const drift = driftM(kn, seconds(a.t, t), seconds(t, b.t));
  if (drift > MAX_DRIFT_M) return null;
  const v = toLocal(a.bow, b.bow);
  const f = (t - a.t) / (b.t - a.t);
  return { bow: fromLocal(a.bow, { x: v.x * f, y: v.y * f }), kn, acc: Math.max(a.acc, b.acc), driftM: drift };
}

/** The moment of a crossing between two fixes can be told: wherever it was, the straight line is near enough. */
export function timeable(a: BowFix, b: BowFix): boolean {
  const half = seconds(a.t, b.t) / 2;
  return driftM(fastest(a, b), half, half) <= MAX_DRIFT_M;
}
