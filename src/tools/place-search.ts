/** What a departure or arrival field offers: my position, my places, then the places found by name. */
import type { AppContext } from '../app';
import { asksForMark, marksNamed, wantsMarks } from '../data/mark-search';
import { API, buildUrl } from '../data/point-client';
import { L, LANG } from '../i18n';
import type { RoutePoint } from '../state/route-link';
import { haversine } from './geo';
import { fallbackQueries, parseCoordinates, passagesNamed, rankGeocoding, withHarbours } from './search';

export type PlaceKind = 'here' | 'home' | 'favourite' | 'recent' | 'place';

export interface PlaceOption {
  kind: PlaceKind;
  /** Absent for « Ma position », asked for once chosen. */
  point?: RoutePoint;
  /** Region and country, to tell namesakes apart. */
  detail?: string;
}

export interface KnownPlaces {
  canLocate: boolean;
  home: RoutePoint | null;
  favourites: readonly RoutePoint[];
  recent: readonly RoutePoint[];
}

export const MY_POSITION = L('Ma position', 'My position');
const SAME_KM = 0.05;
const MAX_FAVOURITES = 6;
const WEEK_MS = 7 * 86_400_000;

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’'-]/g, ' ').toLowerCase().replace(/\s+/g, ' ').trim();

export function localSuggestions(text: string, known: KnownPlaces): PlaceOption[] {
  const q = plain(text);
  const seen: RoutePoint[] = [];
  const take = (kind: PlaceKind, points: readonly RoutePoint[]): PlaceOption[] =>
    points.flatMap((p) => {
      if (seen.some((s) => haversine(s, p) < SAME_KM)) return [];
      seen.push(p);
      return ` ${plain(p.name ?? '')}`.includes(` ${q}`) ? [{ kind, point: { lat: p.lat, lon: p.lon, name: p.name } }] : [];
    });
  return [
    ...(known.canLocate && plain(MY_POSITION).startsWith(q) ? [{ kind: 'here' as const }] : []),
    ...take('home', known.home ? [known.home] : []),
    ...take('favourite', known.favourites).slice(0, MAX_FAVOURITES),
    ...take('recent', known.recent)
  ];
}

interface GeoResult {
  name: string;
  latitude: number;
  longitude: number;
  elevation?: number;
  country?: string;
  admin1?: string;
  population?: number;
}

/** Coordinates, narrows and places of that name, the likeliest first. Throws when the network does. */
export async function findPlaces(ctx: Pick<AppContext, 'client' | 'map'>, text: string, signal: AbortSignal): Promise<PlaceOption[]> {
  const coords = parseCoordinates(text);
  if (coords) return [{ kind: 'place', point: coords, detail: L('Coordonnées', 'Coordinates') }];
  const passages = passagesNamed(text).map((p): PlaceOption => ({ kind: 'place', point: { lat: p.lat, lon: p.lon, name: p.name }, detail: p.detail }));
  let found: GeoResult[] = [];
  let failed: unknown = null;
  try {
    for (const name of [text.trim(), ...fallbackQueries(text)]) {
      const res = await ctx.client.get<{ results?: GeoResult[] }>(buildUrl(API.geocoding, { name, count: 10, language: LANG, format: 'json' }), { cost: 0, signal, ttlMs: WEEK_MS });
      found = res.data.results ?? [];
      if (found.length) break;
    }
  } catch (e) {
    if (signal.aborted || !asksForMark(text)) throw e;
    failed = e;
  }
  // Without a map, rank as if it showed France
  const c = ctx.map?.getCenter() ?? { lat: 46.6, lng: 2.5 };
  const listed = withHarbours(text, found);
  const marks = wantsMarks(text, listed) ? (await marksNamed(text, { lat: c.lat, lon: c.lng })).map((m): PlaceOption => ({ kind: 'place', point: { lat: m.lat, lon: m.lon, name: m.name }, detail: m.detail })) : [];
  // The marks are on the device: without a network the one asked for is still found
  if (failed && !marks.length) throw failed;
  const places = rankGeocoding<GeoResult>(listed, { lat: c.lat, lon: c.lng }).map((r): PlaceOption => ({ kind: 'place', point: { lat: r.latitude, lon: r.longitude, name: r.name }, detail: [r.admin1 !== r.name ? r.admin1 : '', r.country].filter(Boolean).join(', ') }));
  return asksForMark(text) ? [...passages, ...marks, ...places] : [...passages, ...places, ...marks];
}

/** The position of the device, asked for once. Rejects with the browser's error, or null where there is none. */
export function askPosition(): Promise<RoutePoint> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(null);
    navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, name: MY_POSITION, here: true }), reject, { enableHighAccuracy: false, timeout: 15_000, maximumAge: 60_000 });
  });
}

/** Whether the position can be had without asking the sailor anything. */
export async function locationAllowed(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted';
  } catch {
    return false;
  }
}
