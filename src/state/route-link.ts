/**
 * A route in the address: « lat,lon,name;lat,lon,name@departure@boat!choice ». Short, readable, no server.
 * The boat comes after a second « @ », which the versions before it ignore.
 * The sailor's own position is written « ici », never as coordinates.
 */
import type { LatLon } from '../tools/geo';

/** A place of a route. `here`: the position of the device, which must not leave it. */
export interface RoutePoint extends LatLon {
  name?: string;
  here?: true;
}

export type RouteChoice = 'short' | 'fast';

export interface RouteLink {
  points: (RoutePoint | { here: true })[];
  /** ISO time of the departure; absent for « now ». */
  departure?: string;
  choice?: RouteChoice;
  /** The boat it was computed for: a generic profile or a model, never a name given by the sailor. */
  boat?: string;
}

const HERE = 'ici';
const MAX_POINTS = 100;
const NAME_MAX = 60;
const FAST = '!rapide';
const BOAT = /^[a-z0-9.:-]{1,80}$/;

const round = (v: number) => String(Math.round(v * 1e4) / 1e4);
const clean = (name: string) => name.replace(/\s*[;@!]\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

export function encodeRoute(r: RouteLink): string {
  const points = r.points.map((p) => {
    if ('here' in p && p.here) return HERE;
    const { lat, lon, name } = p as RoutePoint;
    const n = clean(name ?? '');
    return `${round(lat)},${round(lon)}${n ? `,${n}` : ''}`;
  });
  return `${points.join(';')}${r.departure ? `@${r.departure.slice(0, 16)}Z` : r.boat ? '@' : ''}${r.boat ? `@${r.boat}` : ''}${r.choice === 'fast' ? FAST : ''}`;
}

export function decodeRoute(text: string): RouteLink | null {
  const fast = text.endsWith(FAST);
  const [path, dep, boat] = (fast ? text.slice(0, -FAST.length) : text).split('@');
  const parts = path.split(';');
  if (parts.length < 2 || parts.length > MAX_POINTS) return null;
  const points: RouteLink['points'] = [];
  for (const part of parts) {
    if (part === HERE) {
      points.push({ here: true });
      continue;
    }
    const [la, lo, ...rest] = part.split(',');
    const lat = Number(la);
    const lon = Number(lo);
    if (!la?.trim() || !lo?.trim() || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
    const name = clean(rest.join(','));
    points.push(name ? { lat, lon, name } : { lat, lon });
  }
  const when = dep ? new Date(dep) : null;
  return { points, ...(when && !Number.isNaN(when.getTime()) ? { departure: when.toISOString() } : {}), ...(fast ? { choice: 'fast' as const } : {}), ...(boat && BOAT.test(boat) ? { boat } : {}) };
}
