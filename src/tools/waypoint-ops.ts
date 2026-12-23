/**
 * Pure operations on a waypoint list (move, insert, remove) and the hand-off of the points
 * between the measure and the route tool. No DOM, no map.
 */
import type { RoutePoint } from '../state/route-link';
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
/** The hour looked at when the route was asked for: its departure. */
let handedDeparture: number | null = null;

export function toRouteHandoff(to: 'measure' | 'route', points: LatLon[], departureMs: number | null = null): void {
  handedDeparture = departureMs;
  handoff = { to, points: points.map((p) => ({ ...p })) };
}

/** The points waiting for this tool, once; null when none were handed over for it. */
export function takeHandoff(to: 'measure' | 'route'): LatLon[] | null {
  if (!handoff || handoff.to !== to) return null;
  const pts = handoff.points;
  handoff = null;
  return pts;
}

/** The departure handed over with the points, once. */
export function takeHandedDeparture(): number | null {
  const at = handedDeparture;
  handedDeparture = null;
  return at;
}

/* "Itinéraire vers ce lieu" and "Partir d'ici": what the route tool starts with. */

const START_KEY = 'kornog.route.start';
let startFirst = false;

/** The first point of the last route the user laid, kept on this device only. */
export function lastRouteStart(): LatLon | null {
  try {
    const v = JSON.parse(localStorage.getItem(START_KEY) ?? 'null') as Partial<LatLon> | null;
    return v && Number.isFinite(v.lat) && Number.isFinite(v.lon) ? { lat: v.lat as number, lon: v.lon as number } : null;
  } catch {
    return null;
  }
}

export function rememberRouteStart(p: LatLon | undefined): void {
  if (!p) return;
  try {
    localStorage.setItem(START_KEY, JSON.stringify({ lat: p.lat, lon: p.lon }));
  } catch {
    // storage full or blocked: the shortcut just has no memory
  }
}

let heldStart: LatLon | null = null;

/** The route tool reports its points: a start laid alone waits for its destination, even once the tool is closed. */
export function holdRouteStart(points: LatLon[]): void {
  heldStart = points.length === 1 ? { ...points[0] } : null;
}

/**
 * Points to hand to the route tool. "to": start from the one already laid without a destination,
 * else the live GPS fix, else the last route start (never the destination itself);
 * with neither, only the destination is placed and the next tap on the map becomes the start
 * (`startFirst`). "from": the place is the start and the user taps or searches the destination.
 */
export function placeRoutePoints(kind: 'to' | 'from', place: RoutePoint, known: { gps: RoutePoint | null; last: RoutePoint | null }): { points: RoutePoint[]; startFirst: boolean } {
  if (kind === 'from') return { points: [place], startFirst: false };
  const start = [heldStart, known.gps, known.last].find((p) => p && haversine(p, place) > 0.02);
  return start ? { points: [start, place], startFirst: false } : { points: [place], startFirst: true };
}

export function setStartFirst(v: boolean): void {
  startFirst = v;
}
/** True once for the route tool that opens right after a "to" hand-off without a start. */
export function takeStartFirst(): boolean {
  const v = startFirst;
  startFirst = false;
  return v;
}
