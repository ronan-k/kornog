/**
 * Pure navigation maths for the "Naviguer" mode. Great-circle (not rhumb-line) throughout:
 * bearings are initial great-circle bearings, cross-track and along-track are the spherical
 * formulas, distances are in nautical miles. Over the distances a boat covers between two
 * fixes the difference with a rhumb line is far below GPS accuracy.
 *
 * Cross-track error is positive to starboard (the boat is to the right of the track, looking
 * from the leg start to the leg end) and negative to port.
 */
import { L } from '../i18n';
import { bearing, EARTH_RADIUS_KM, haversine, KM_PER_NM, rad, type LatLon } from './geo';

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

/** Farther than this from the route, the boat is on its way to the start, NM. */
export const ON_ROUTE_NM = 1;

/** Distance to a leg, ends included, NM. */
export function legDistanceNm(boat: LatLon, from: LatLon, to: LatLon): number {
  const t = crossTrack(boat, from, to);
  if (t.alongNm < 0) return distanceNm(boat, from);
  return t.alongNm > t.legNm ? distanceNm(boat, to) : Math.abs(t.xteNm);
}

/** End of the leg a boat is on when the navigation starts: the first one unless it is clearly on a later leg. */
export function startLeg(points: LatLon[], boat: LatLon): number {
  const off = (i: number): number => legDistanceNm(boat, points[i - 1], points[i]);
  let best = 1;
  for (let i = 2; i < points.length; i++) if (off(i) < off(best) - 0.05) best = i;
  return off(best) <= ON_ROUTE_NM ? best : 1;
}

/** Side of the route the boat is on, in words; 'centre' is a key that code compares. */
export function xteSide(xteNm: number, centreNm = 0.005): string {
  if (Math.abs(xteNm) < centreNm) return 'centre';
  return xteNm > 0 ? L('tribord', 'starboard') : L('bâbord', 'port');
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

/** A point of the path followed. `turn`: added to round the coast, not placed by the user. */
export type NavPoint = LatLon & { turn?: boolean };

/** Marks the added points of a route: the user's own are named by a number alone (« 2 », not « 1a »). */
export const markTurns = (points: LatLon[], names?: string[]): NavPoint[] => points.map((p, i) => ({ lat: p.lat, lon: p.lon, ...(names?.[i] && !/^\d+$/.test(names[i]) ? { turn: true } : {}) }));

export interface WaypointAhead {
  /** Index in the path of the user's waypoint being sailed to. */
  index: number;
  /** Its number among the user's points, and how many there are. */
  number: number;
  total: number;
  /** Number of the turn sailed to before it; null when the waypoint itself is next. */
  turn: number | null;
  /** Turns between the waypoint before and this one. */
  turns: number;
}

export function waypointAhead(points: NavPoint[], next: number): WaypointAhead {
  let index = next;
  while (index < points.length - 1 && points[index].turn) index++;
  let from = index - 1;
  while (from > 0 && points[from].turn) from--;
  const own = (list: NavPoint[]) => list.filter((p) => !p.turn).length;
  return { index, number: own(points.slice(0, index)) + 1, total: own(points.slice(0, -1)) + 1, turn: index === next ? null : next - from, turns: index - 1 - from };
}

/** Past a turn: beyond the line that halves the angle between its two legs, so a corner cut inside counts. */
function hasTurned(boat: LatLon, from: LatLon, turn: LatLon, to: LatLon): boolean {
  const d = distanceNm(turn, boat);
  if (d === 0) return true;
  if (d > PERPENDICULAR_MAX_XTE_NM) return false;
  const inbound = bearing(from, turn);
  const halfway = inbound + angleDiff(inbound, bearing(turn, to)) / 2;
  return Math.cos(rad(angleDiff(halfway, bearing(turn, boat)))) >= 0;
}

export interface Advance {
  /** Index of the waypoint now being sailed to (stays the last one when finished). */
  next: number;
  /** Waypoint indexes reached by this fix, in order. */
  reached: number[];
  finished: boolean;
}

/** Moves the active leg forward past every waypoint this fix has reached. `next` is the target index (at least 1). */
export function advanceLegs(points: NavPoint[], next: number, boat: LatLon, radiusNm = ARRIVAL_NM): Advance {
  const reached: number[] = [];
  let i = Math.max(1, next);
  while (i < points.length && (hasArrived(boat, points[i - 1], points[i], radiusNm) || (points[i].turn && i < points.length - 1 && hasTurned(boat, points[i - 1], points[i], points[i + 1])))) {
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

