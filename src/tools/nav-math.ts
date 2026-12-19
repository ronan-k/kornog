/**
 * Pure navigation maths for the "Naviguer" mode. Great-circle (not rhumb-line) throughout:
 * bearings are initial great-circle bearings, cross-track and along-track are the spherical
 * formulas, distances are in nautical miles. Over the distances a boat covers between two
 * fixes the difference with a rhumb line is far below GPS accuracy.
 *
 * Cross-track error is positive to starboard (the boat is to the right of the track, looking
 * from the leg start to the leg end) and negative to port.
 */
import { bearing, EARTH_RADIUS_KM, haversine, KM_PER_NM, type LatLon } from './geo';

const rad = (d: number) => (d * Math.PI) / 180;
const R_NM = EARTH_RADIUS_KM / KM_PER_NM;

/** Default arrival circle radius, NM. */
export const ARRIVAL_NM = 0.05;
/** Beyond this cross-track distance, passing the perpendicular of the leg end is not an arrival. */
export const PERPENDICULAR_MAX_XTE_NM = 0.5;
/** Below this speed an ETA at current speed is meaningless. */
export const MIN_ETA_KN = 0.1;
export const WIND_REFETCH_NM = 2;
export const WIND_REFETCH_MS = 30 * 60_000;

export const distanceNm = (a: LatLon, b: LatLon): number => haversine(a, b) / KM_PER_NM;
export const bearingDeg = (a: LatLon, b: LatLon): number => bearing(a, b);

/** Signed shortest rotation from a to b in degrees, in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  const d = (((b - a) % 360) + 540) % 360 - 180;
  return d === -180 ? 180 : d;
}

/** Moves `prev` toward `next` by a fraction `alpha` along the shortest arc; result in [0, 360). */
export function smoothAngle(prev: number | null, next: number, alpha: number): number {
  if (prev === null) return next;
  return (prev + angleDiff(prev, next) * alpha + 360) % 360;
}

export interface CrossTrack {
  /** Signed cross-track error, NM: positive to starboard. */
  xteNm: number;
  /** Distance from the leg start measured along the track, NM (negative before the start). */
  alongNm: number;
  legNm: number;
  /** Distance still to run along the track to the leg end, NM. */
  remainingNm: number;
}

export function crossTrack(boat: LatLon, from: LatLon, to: LatLon): CrossTrack {
  const legNm = distanceNm(from, to);
  const d13 = distanceNm(from, boat) / R_NM;
  if (d13 === 0) return { xteNm: 0, alongNm: 0, legNm, remainingNm: legNm };
  const dTheta = rad(bearing(from, boat) - bearing(from, to));
  const sinXt = Math.sin(d13) * Math.sin(dTheta);
  const xt = Math.asin(Math.max(-1, Math.min(1, sinXt)));
  const alongAbs = Math.acos(Math.max(-1, Math.min(1, Math.cos(d13) / Math.cos(xt)))) * R_NM;
  const ahead = Math.cos(dTheta) >= 0;
  const alongNm = ahead ? alongAbs : -alongAbs;
  return { xteNm: xt * R_NM, alongNm, legNm, remainingNm: legNm - alongNm };
}

export function xteSide(xteNm: number, centreNm = 0.005): 'bâbord' | 'tribord' | 'centre' {
  if (Math.abs(xteNm) < centreNm) return 'centre';
  return xteNm > 0 ? 'tribord' : 'bâbord';
}

/** Velocity made good toward a bearing, knots (negative when moving away); null without a course. */
export function vmgKn(sogKn: number, cogDeg: number | null, bearingToDeg: number): number | null {
  if (cogDeg === null) return null;
  return sogKn * Math.cos(rad(angleDiff(cogDeg, bearingToDeg)));
}

/** Arrival time in ms at a constant speed, null when the speed is unknown or too low. */
export function etaMs(nowMs: number, distNm: number, speedKn: number | null): number | null {
  if (speedKn === null || !(speedKn >= MIN_ETA_KN)) return null;
  return nowMs + (distNm / speedKn) * 3_600_000;
}

/** NM to the final waypoint: what is left to the next waypoint, plus the legs after it. */
export function remainingRouteNm(points: LatLon[], nextIndex: number, toNextNm: number): number {
  let total = toNextNm;
  for (let i = nextIndex + 1; i < points.length; i++) total += distanceNm(points[i - 1], points[i]);
  return total;
}

/** Arrived at the end of a leg: inside the arrival circle, or past the perpendicular while close to the track. */
export function hasArrived(boat: LatLon, from: LatLon, to: LatLon, radiusNm = ARRIVAL_NM): boolean {
  if (distanceNm(boat, to) <= radiusNm) return true;
  const ct = crossTrack(boat, from, to);
  return ct.legNm > 0 && ct.alongNm >= ct.legNm && Math.abs(ct.xteNm) <= PERPENDICULAR_MAX_XTE_NM;
}

export interface Advance {
  /** Index of the waypoint now being sailed to (stays the last one when finished). */
  next: number;
  /** Waypoint indexes reached by this fix, in order. */
  reached: number[];
  finished: boolean;
}

/** Moves the active leg forward past every waypoint this fix has reached. `next` is the target index (at least 1). */
export function advanceLegs(points: LatLon[], next: number, boat: LatLon, radiusNm = ARRIVAL_NM): Advance {
  const reached: number[] = [];
  let i = Math.max(1, next);
  while (i < points.length && hasArrived(boat, points[i - 1], points[i], radiusNm)) {
    reached.push(i);
    if (i === points.length - 1) return { next: i, reached, finished: true };
    i++;
  }
  return { next: Math.min(i, points.length - 1), reached, finished: false };
}

export interface WindPoint {
  lat: number;
  lon: number;
  t: number;
}

/** Refetch the forecast at the boat only after moving over 2 NM or 30 minutes. */
export function shouldRefetchWind(last: WindPoint | null, now: WindPoint): boolean {
  if (!last) return true;
  return distanceNm(last, now) > WIND_REFETCH_NM || now.t - last.t >= WIND_REFETCH_MS;
}

/** Forecast wind above the user's threshold, on the mean wind or the gusts. */
export function windAlerts(wind: { twsKn: number; gustKn: number | null } | null, s: { windKn: number }): boolean {
  if (!wind) return false;
  return wind.twsKn >= s.windKn || (wind.gustKn ?? 0) >= s.windKn;
}

