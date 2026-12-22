/**
 * A flat patch of sea around a point, in metres: x east, y north. Over the few miles of a race
 * course the error against the sphere is far below the GPS error, and vectors stay readable.
 */
import { deg, EARTH_RADIUS_KM, rad, type LatLon } from '../tools/geo';

export interface Vec {
  /** East, metres (or metres per second). */
  x: number;
  /** North. */
  y: number;
}

const R_M = EARTH_RADIUS_KM * 1000;
/** Metres per second in one knot. */
export const MS_PER_KN = 1852 / 3600;

export function toLocal(o: LatLon, p: LatLon): Vec {
  const dLon = ((p.lon - o.lon + 540) % 360) - 180;
  return { x: rad(dLon) * R_M * Math.cos(rad(o.lat)), y: rad(p.lat - o.lat) * R_M };
}

export function fromLocal(o: LatLon, v: Vec): LatLon {
  return { lat: o.lat + deg(v.y / R_M), lon: ((o.lon + deg(v.x / (R_M * Math.cos(rad(o.lat)))) + 540) % 360) - 180 };
}

/** Longitude `lon` written within half a turn of `near`: a line across the 180th meridian stays short. */
export const nearLon = (lon: number, near: number): number => near + ((((lon - near + 540) % 360) + 360) % 360) - 180;

export const norm360 = (d: number): number => ((d % 360) + 360) % 360;

/** Vector of a length toward a bearing (degrees from north, clockwise). */
export const polar = (bearingDeg: number, length: number): Vec => ({ x: length * Math.sin(rad(bearingDeg)), y: length * Math.cos(rad(bearingDeg)) });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec, b: Vec): number => a.x * b.y - a.y * b.x;
export const norm = (a: Vec): number => Math.hypot(a.x, a.y);
export const bearingOf = (a: Vec): number => norm360(deg(Math.atan2(a.x, a.y)));

/** Point at `lengthM` from `p` on a bearing. */
export const offset = (p: LatLon, bearingDeg: number, lengthM: number): LatLon => fromLocal(p, polar(bearingDeg, lengthM));
export const distanceM = (a: LatLon, b: LatLon): number => norm(toLocal(a, b));
export const bearingTo = (a: LatLon, b: LatLon): number => bearingOf(toLocal(a, b));
