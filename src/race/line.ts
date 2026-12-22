/**
 * The starting line: length, bearing, favoured end, and the boat against it. Every result carries
 * its uncertainty, from the GPS radius of the boat and of each end and from how well the wind is
 * known: a phone is a few metres off, which is a boat length or more at the line.
 */
import type { LatLon } from '../tools/geo';
import { angleDiff } from '../tools/nav-math';
import { add, bearingOf, cross, dot, MS_PER_KN, norm, norm360, polar, sub, toLocal, type Vec } from './plane';

export interface LineEnd extends LatLon {
  /** GPS radius when it was pinged, metres; 0 when placed on the map. */
  acc: number;
  at: number;
  by: 'gps' | 'map';
}

export interface StartLine {
  /** Outer end, left looking up the course. */
  pin: LineEnd;
  /** Committee boat, usually the starboard end. */
  committee: LineEnd;
}

export type LineEndId = keyof StartLine;

export interface LineGeometry {
  lengthM: number;
  /** From the pin to the committee boat, degrees true. */
  bearingDeg: number;
  /** Uncertainty of the bearing from the two GPS radii, degrees. */
  sigmaDeg: number;
}

export function lineGeometry(l: StartLine): LineGeometry {
  const v = toLocal(l.pin, l.committee);
  const lengthM = norm(v);
  return { lengthM, bearingDeg: bearingOf(v), sigmaDeg: (Math.atan2(Math.hypot(l.pin.acc, l.committee.acc), Math.max(lengthM, 1)) * 180) / Math.PI };
}

export interface KnownWind {
  /** Where the wind comes from, degrees true. */
  twd: number;
  /** Uncertainty of the direction, degrees. */
  sigma: number;
}

export interface LineBias {
  favoured: LineEndId | 'neutral';
  /** The first leg: the wind tells the better end of a beat or a run, not of a reach. */
  start: 'beat' | 'run' | 'reach';
  /** Angle between the line and a line square to the wind, degrees, never negative. */
  deg: number;
  /** How much further along the first leg the better end is, metres. */
  gainM: number;
  sigmaDeg: number;
  /** The « committee » end is on the left looking up the course: ends probably pinged the wrong way round. */
  swapped: boolean;
}

/** First leg within this of the wind's axis: started as a beat, or as a run. */
const AXIS_DEG = 60;

/** Which end is further upwind (downwind when the first leg is a run), and by how much. */
export function lineBias(l: StartLine, wind: KnownWind, courseDir = wind.twd): LineBias {
  const g = lineGeometry(l);
  const upwindM = dot(toLocal(l.pin, l.committee), polar(wind.twd, 1));
  const deg = g.lengthM > 0 ? (Math.asin(Math.min(1, Math.abs(upwindM) / g.lengthM)) * 180) / Math.PI : 0;
  const sigmaDeg = Math.hypot(g.sigmaDeg, wind.sigma);
  const off = Math.abs(angleDiff(courseDir, wind.twd));
  const start = off <= AXIS_DEG ? 'beat' : off >= 180 - AXIS_DEG ? 'run' : 'reach';
  const clear = start !== 'reach' && deg >= 0.5 && deg > sigmaDeg;
  return {
    favoured: !clear ? 'neutral' : upwindM > 0 === (start === 'beat') ? 'committee' : 'pin',
    start,
    deg,
    gainM: Math.abs(upwindM),
    sigmaDeg,
    swapped: Math.abs(angleDiff(g.bearingDeg, norm360(courseDir + 90))) > 90
  };
}

export interface BoatFix extends LatLon {
  acc: number;
  cog: number | null;
  sogKt: number | null;
}

export interface ToLine {
  /** Metres from the bow to the line (or its extension): positive before it, negative on the course side. */
  distM: number;
  sigmaM: number;
  /** Seconds to the line on this course at this speed; null when it does not lead there. */
  timeS: number | null;
  sigmaS: number | null;
  /** The end the bow is past, by more than the GPS error: there, only the extension of the line is near. */
  beyond: LineEndId | null;
  /** The course crosses between the two ends (null without a crossing). */
  within: boolean | null;
  /** Closing speed toward the line, m/s. */
  closingMs: number;
}

/** Unit normal of the line, pointing to the course side. */
function toCourse(l: StartLine, courseDir: number): Vec {
  const v = toLocal(l.pin, l.committee);
  const length = Math.max(norm(v), 0.1);
  const n = { x: -v.y / length, y: v.x / length };
  return dot(n, polar(courseDir, 1)) < 0 ? { x: -n.x, y: -n.y } : n;
}

/** Metres from a point to the line or its extension: positive before it, negative on the course side. */
export const behindM = (l: StartLine, p: LatLon, courseDir: number): number => -dot(toLocal(l.pin, p), toCourse(l, courseDir));

/** Below this closing speed a time to the line means nothing. */
const MIN_CLOSING_MS = 0.25;

/**
 * The bow against the line. `bowM` is how far the bow is ahead of the phone; `courseDir` any
 * bearing that points to the course side (the wind for an upwind start).
 */
export function toLine(l: StartLine, boat: BoatFix, bowM: number, courseDir: number): ToLine {
  const v = toLocal(l.pin, l.committee);
  const length = Math.max(norm(v), 0.1);
  const n = toCourse(l, courseDir);
  // Stopped, the heading is unknown: take the worst case, bow toward the line
  const bow = add(toLocal(l.pin, boat), boat.cog === null ? { x: n.x * bowM, y: n.y * bowM } : polar(boat.cog, bowM));
  const distM = -dot(bow, n);
  const along = dot(bow, v) / length ** 2;
  const beyond = along * length < -Math.hypot(boat.acc, l.pin.acc) ? 'pin' : (along - 1) * length > Math.hypot(boat.acc, l.committee.acc) ? 'committee' : null;
  const sigmaM = Math.hypot(boat.acc, (1 - along) * l.pin.acc, along * l.committee.acc);
  const speed = boat.cog === null || boat.sogKt === null ? { x: 0, y: 0 } : polar(boat.cog, boat.sogKt * MS_PER_KN);
  const closingMs = dot(speed, n);
  if (distM <= 0 || closingMs < MIN_CLOSING_MS) return { distM, sigmaM, timeS: null, sigmaS: null, beyond, within: null, closingMs };
  const timeS = distM / closingMs;
  const at = dot(add(bow, { x: speed.x * timeS, y: speed.y * timeS }), v) / length ** 2;
  return { distM, sigmaM, timeS, sigmaS: sigmaM / closingMs, beyond, within: at >= 0 && at <= 1, closingMs };
}

/**
 * « over »: on the course side by more than the GPS error. « doubt »: within the GPS error of the
 * line, either side: only the committee can tell. « early »: would cross before the gun.
 */
export type StartState = 'over' | 'doubt' | 'early' | 'on-time' | 'late' | 'away' | 'started';

export interface StartStatus {
  state: StartState;
  /** Seconds to lose before the line (negative: that much late). */
  burnS: number | null;
}

export function startStatus(r: ToLine, remainingS: number): StartStatus {
  if (remainingS <= 0) return { state: 'started', burnS: null };
  const burnS = r.timeS === null ? null : remainingS - r.timeS;
  if (r.distM < -r.sigmaM) return { state: 'over', burnS };
  if (r.distM <= r.sigmaM) return { state: 'doubt', burnS };
  if (burnS === null) return { state: 'away', burnS };
  const tolerance = Math.max(1, r.sigmaS ?? 0);
  return { state: burnS > tolerance ? 'early' : burnS < -tolerance ? 'late' : 'on-time', burnS };
}

/** Where the step a→b crosses the segment p–q, as a fraction of the step; null when it does not. */
export function crossingFraction(a: LatLon, b: LatLon, p: LatLon, q: LatLon): number | null {
  const s = toLocal(p, q);
  const from = toLocal(p, a);
  const step = sub(toLocal(p, b), from);
  const d = cross(step, s);
  if (Math.abs(d) < 1e-9) return null;
  const back = { x: -from.x, y: -from.y };
  const f = cross(back, s) / d;
  const g = cross(back, step) / d;
  return f >= 0 && f <= 1 && g >= 0 && g <= 1 ? f : null;
}
