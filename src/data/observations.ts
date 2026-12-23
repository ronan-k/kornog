/**
 * Wind measured by shore stations, read from winds.mobi (one small request that gathers several
 * networks). Only networks whose data may be reused are kept: OpenWindMap (community licence, to be
 * credited and only mixed with open data), FFVL (Licence Ouverte 2.0), airport reports (public
 * domain) and MeteoSwiss (open data). winds.mobi asks not to overload it and not to sell its data.
 * Speeds are km/h upstream, m/s here; directions are where the wind comes from.
 */
import { withTimeout } from './timeout';

export type Provider = 'openwindmap' | 'ffvl' | 'metar' | 'meteoswiss';

const PROVIDERS: Record<string, Provider> = {
  'openwindmap.org': 'openwindmap',
  'ffvl.fr': 'ffvl',
  'aviationweather.gov': 'metar',
  'meteoswiss.ch': 'meteoswiss'
};

export interface Station {
  id: string;
  name: string;
  provider: Provider;
  lat: number;
  lon: number;
  /** Metres above sea level; null when not given. */
  alt: number | null;
  peak: boolean;
  tz: string;
  /** UNIX seconds of the measure. */
  time: number;
  /** Degrees the wind comes from; null when unknown. */
  direction: number | null;
  /** Mean wind, m/s. */
  speed: number;
  gust: number | null;
}

export interface Reading {
  time: number;
  speed: number;
  gust: number | null;
  direction: number | null;
}

export interface NearStation extends Station {
  km: number;
  ageS: number;
  /** Older than half an hour: said on screen. */
  stale: boolean;
  /** High above the sea, where the wind is not the wind on the water. */
  high: boolean;
}

export const STALE_AFTER_S = 30 * 60;
export const HIDE_AFTER_S = 2 * 3600;
/** How long an answer is kept, and so how often a station is asked again at most. */
export const REFRESH_MS = 5 * 60_000;
export const RADIUS_KM = 40;
const HIGH_M = 150;
const SAME_SPOT_KM = 0.25;
/** Above these, a sensor is broken (m/s). */
const MAX_MEAN = 70;
const MAX_GUST = 100;
const API = 'https://winds.mobi/api/2.3/stations/';
const KEYS = ['pv-name', 'short', 'name', 'alt', 'peak', 'tz', 'loc', 'last._id', 'last.w-dir', 'last.w-avg', 'last.w-max'];
const HISTORY_S = 3 * 3600;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One measure as sent, or null when it cannot be trusted. */
function reading(v: unknown, now: number): Reading | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const time = num(r._id);
  const mean = num(r['w-avg']);
  if (time === null || mean === null || mean < 0 || mean / 3.6 > MAX_MEAN || time > now + 300) return null;
  const max = num(r['w-max']);
  const dir = num(r['w-dir']);
  return {
    time,
    speed: mean / 3.6,
    // A gust under the mean is a sensor fault: unknown, not the mean
    gust: max !== null && max >= mean && max / 3.6 <= MAX_GUST ? max / 3.6 : null,
    direction: dir !== null && dir >= 0 && dir <= 360 ? dir % 360 : null
  };
}

/** The stations of an answer that are trustworthy, reusable and less than two hours old. */
export function parseStations(json: unknown, now: number): Station[] {
  if (!Array.isArray(json)) return [];
  const out: Station[] = [];
  for (const item of json) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const provider = PROVIDERS[String(s['pv-name'])];
    const at = (s.loc as { coordinates?: unknown[] } | undefined)?.coordinates;
    const lon = num(at?.[0]);
    const lat = num(at?.[1]);
    const r = reading(s.last, now);
    if (!provider || typeof s._id !== 'string' || lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180 || !r || now - r.time > HIDE_AFTER_S) continue;
    const name = [s.short, s.name].find((n): n is string => typeof n === 'string' && n.trim() !== '');
    out.push({ id: s._id, name: (name ?? s._id).trim().slice(0, 60), provider, lat, lon, alt: num(s.alt), peak: s.peak === true, tz: typeof s.tz === 'string' ? s.tz : 'UTC', ...r });
  }
  return out;
}

/** The measures of the last hours, oldest first. */
export function parseHistory(json: unknown, now: number, seconds = HISTORY_S): Reading[] {
  if (!Array.isArray(json)) return [];
  return json
    .map((v) => reading(v, now))
    .filter((r): r is Reading => r !== null && now - r.time <= seconds + 600)
    .sort((a, b) => a.time - b.time);
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const y = (a.lat - b.lat) * 111.2;
  const x = (((a.lon - b.lon + 540) % 360) - 180) * 111.2 * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.hypot(x, y);
}

/** Two networks can list the same mast: one of them, the freshest, is enough. */
export function dedupe(stations: Station[]): Station[] {
  const kept: Station[] = [];
  for (const s of [...stations].sort((a, b) => b.time - a.time)) if (!kept.some((k) => distanceKm(k, s) < SAME_SPOT_KM)) kept.push(s);
  return kept;
}

export function describeStation(s: Station, at: { lat: number; lon: number }, now: number): NearStation {
  const ageS = Math.max(0, now - s.time);
  return { ...s, km: distanceKm(s, at), ageS, stale: ageS > STALE_AFTER_S, high: s.peak || (s.alt ?? 0) > HIGH_M };
}

/** The useful stations around a place, best first: close, fresh and low. */
export function nearestStations(stations: Station[], at: { lat: number; lon: number }, now: number, count = 3): NearStation[] {
  const score = (s: NearStation) => s.km + (s.stale ? 15 : 0) + (s.high ? 20 : 0);
  return dedupe(stations)
    .map((s) => describeStation(s, at, now))
    .filter((s) => s.km <= RADIUS_KM && s.ageS <= HIDE_AFTER_S)
    .sort((a, b) => score(a) - score(b))
    .slice(0, count);
}

/** For a map: the freshest first, then only those far enough on screen from the ones already kept. */
export function thin<T extends Station>(stations: T[], project: (s: T) => { x: number; y: number }, spacing: number): T[] {
  const kept: { s: T; x: number; y: number }[] = [];
  for (const s of [...stations].sort((a, b) => b.time - a.time)) {
    const p = project(s);
    if (kept.every((k) => Math.hypot(k.x - p.x, k.y - p.y) >= spacing)) kept.push({ s, x: p.x, y: p.y });
  }
  return kept.map((k) => k.s);
}

/** A value of an hourly series at a moment, between the two hours around it; null when one is missing. */
export function forecastAt(series: { time: number[]; speed: (number | null)[] }, t: number): number | null {
  const i = series.time.findIndex((x) => x >= t);
  if (i < 0) return null;
  const b = series.speed[i];
  if (series.time[i] === t) return b ?? null;
  const a = i > 0 ? series.speed[i - 1] : null;
  if (a === null || a === undefined || b === null || b === undefined) return null;
  return a + ((b - a) * (t - series.time[i - 1])) / (series.time[i] - series.time[i - 1]);
}

export type Verdict = 'stronger' | 'weaker' | 'as-forecast';

/** Three knots of difference and more is worth saying (m/s in). */
export function compareWithForecast(observed: number, forecast: number | null): Verdict | null {
  if (forecast === null) return null;
  const d = observed - forecast;
  return Math.abs(d) < (3 * 1852) / 3600 ? 'as-forecast' : d > 0 ? 'stronger' : 'weaker';
}

export interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface ObservationClient {
  /** Stations around a place. Only a point rounded to about 10 km leaves the device. */
  around: (lat: number, lon: number) => Promise<Station[]>;
  inBox: (box: Box) => Promise<Station[]>;
  /** The last three hours, or as many seconds as asked. */
  history: (id: string, duration?: number) => Promise<Reading[]>;
  /** The nearest measure of less than half an hour, or null. */
  nearestFresh: (lat: number, lon: number) => Promise<NearStation | null>;
}

export function createObservationClient(
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i),
  clock: () => number = Date.now
): ObservationClient {
  const kept = new Map<string, { at: number; data: Promise<unknown> }>();
  const seconds = () => Math.floor(clock() / 1000);

  function get(url: string): Promise<unknown> {
    const hit = kept.get(url);
    if (hit && clock() - hit.at < REFRESH_MS) return hit.data;
    const data = fetcher(url, { signal: withTimeout(undefined, 10_000), credentials: 'omit', referrerPolicy: 'origin' }).then((r) => {
      if (!r.ok) throw new Error(`winds.mobi ${r.status}`);
      return r.json() as Promise<unknown>;
    });
    kept.set(url, { at: clock(), data });
    data.catch(() => kept.delete(url));
    if (kept.size > 40) kept.delete(kept.keys().next().value as string);
    return data;
  }

  const query = (params: [string, string][]) => `${API}?${new URLSearchParams([...params, ['last-measure', String(HIDE_AFTER_S)], ...KEYS.map((k): [string, string] => ['keys', k])])}`;
  const tenth = (v: number) => String(Math.round(v * 10) / 10);

  const around = async (lat: number, lon: number) => {
    // The margin covers the rounding of the point
    const data = await get(query([['near-lat', tenth(lat)], ['near-lon', tenth(lon)], ['near-distance', String((RADIUS_KM + 8) * 1000)], ['limit', '60']]));
    return parseStations(data, seconds());
  };

  return {
    around,
    inBox: async (box) => {
      const out = (v: number, up: boolean, limit: number) => String(Math.min(limit, Math.max(-limit, (up ? Math.ceil(v * 2) : Math.floor(v * 2)) / 2)));
      const data = await get(query([['within-pt1-lat', out(box.north, true, 90)], ['within-pt1-lon', out(box.east, true, 180)], ['within-pt2-lat', out(box.south, false, 90)], ['within-pt2-lon', out(box.west, false, 180)], ['limit', '300']]));
      return parseStations(data, seconds());
    },
    history: async (id, duration = HISTORY_S) => {
      const keys = ['w-dir', 'w-avg', 'w-max'].map((k) => `&keys=${k}`).join('');
      return parseHistory(await get(`${API}${encodeURIComponent(id)}/historic/?duration=${duration}${keys}`), seconds(), duration);
    },
    nearestFresh: async (lat, lon) => nearestStations(await around(lat, lon), { lat, lon }, seconds()).find((s) => !s.stale) ?? null
  };
}

export const observations = createObservationClient();

/** For the cockpit and the navigation: the nearest measure of less than half an hour, or null (offline included). */
export const nearestFreshObservation = (lat: number, lon: number): Promise<NearStation | null> => observations.nearestFresh(lat, lon).catch(() => null);
