/**
 * Pure operations on a waypoint list (move, insert, remove) and the hand-off of the points
 * between the measure and the route tool. No DOM, no map.
 */
import { bearing, destination, haversine, type LatLon } from './geo';

export interface Edited {
  points: LatLon[];
  /** Where the point of interest ended up (the moved or the inserted one). */
  index: number;
}

/** Swap the point with its neighbour: direction +1 moves it down the list, -1 up. */
export function movePoint(points: LatLon[], i: number, direction: 1 | -1): Edited {
  const j = i + direction;
  if (i < 0 || i >= points.length || j < 0 || j >= points.length) return { points: points.slice(), index: i };
  const out = points.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return { points: out, index: j };
}

/** A new point halfway on the great circle between point i and point i + 1. */
export function insertBetween(points: LatLon[], i: number): Edited {
  if (i < 0 || i + 1 >= points.length) return { points: points.slice(), index: i };
  const a = points[i];
  const b = points[i + 1];
  const mid = destination(a, bearing(a, b), haversine(a, b) / 2);
  const out = points.slice();
  out.splice(i + 1, 0, mid);
  return { points: out, index: i + 1 };
}

export function removePoint(points: LatLon[], i: number): LatLon[] {
  return i >= 0 && i < points.length ? points.filter((_, k) => k !== i) : points.slice();
}

/* The measure tool hands its points to the route tool (and back) through this one slot. */
let handoff: { to: 'measure' | 'route'; points: LatLon[] } | null = null;

export function toRouteHandoff(to: 'measure' | 'route', points: LatLon[]): void {
  handoff = { to, points: points.map((p) => ({ ...p })) };
}

/** The points waiting for this tool, once; null when none were handed over for it. */
export function takeHandoff(to: 'measure' | 'route'): LatLon[] | null {
  if (!handoff || handoff.to !== to) return null;
  const pts = handoff.points;
  handoff = null;
  return pts;
}
