/**
 * Water levels measured by the French tide gauges (Shom and its partners, REFMAR, Licence Ouverte 2.0),
 * in metres above chart datum, one raw value every ten minutes. Where the gauge stands in a port whose
 * harmonic constants Kornog has, the difference with the predicted tide is what wind and pressure do.
 */
import { distanceKm, HIDE_AFTER_S, REFRESH_MS } from './observations';
import { nearestPort, tidalLevel } from './tides';
import { withTimeout } from './timeout';

export interface Gauge {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

export interface Level {
  time: number;
  level: number;
}

export interface GaugeReading {
  gauge: Gauge;
  km: number;
  /** Oldest first, over the last three hours. */
  levels: Level[];
  last: Level;
}

/** A gauge says nothing about a place farther than this. */
const NEAR_KM = 12;
/** The gauge and the port of the constants must be the same harbour. */
const SAME_PORT_KM = 3;
const BASE = 'https://services.data.shom.fr/maregraphie';

/** « LE_CROUESTY » reads « Le Crouesty ». */
const tidy = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/(^|[ -])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());

export function parseGauges(json: unknown): Gauge[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((g: Record<string, unknown>) => {
    const { shom_id: id, name, latitude: lat, longitude: lon } = g ?? {};
    return typeof id === 'string' && /^\d+$/.test(id) && typeof name === 'string' && !/VIGICRUES/i.test(name) && typeof lat === 'number' && typeof lon === 'number' ? [{ id, name: tidy(name), lat, lon }] : [];
  });
}

/** Gauges within reach of a place, nearest first. */
function gaugesNear(gauges: Gauge[], lat: number, lon: number): { gauge: Gauge; km: number }[] {
  return gauges
    .map((gauge) => ({ gauge, km: distanceKm(gauge, { lat, lon }) }))
    .filter((g) => g.km <= NEAR_KM)
    .sort((a, b) => a.km - b.km);
}

export const gaugeFor = (gauges: Gauge[], lat: number, lon: number): { gauge: Gauge; km: number } | null => gaugesNear(gauges, lat, lon)[0] ?? null;

/** Times are UTC: « 2026/12/23 09:00:00 ». */
export function parseLevels(json: unknown, now: number): Level[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) return [];
  return data
    .flatMap((d: { value?: unknown; timestamp?: unknown }) => {
      const time = typeof d?.timestamp === 'string' ? Date.parse(`${d.timestamp.replace(/\//g, '-').replace(' ', 'T')}Z`) / 1000 : NaN;
      const level = d?.value;
      // The largest tides of the French coast stay well inside these
      return typeof level === 'number' && Number.isFinite(level) && level > -3 && level < 18 && time <= now + 300 ? [{ time, level }] : [];
    })
    .sort((a, b) => a.time - b.time);
}

/** Predicted height at the gauge, metres above chart datum; null without constants for that harbour. */
export function predictedAt(gauge: Gauge, t: number): number | null {
  const near = nearestPort(gauge.lat, gauge.lon);
  return near && near.km <= SAME_PORT_KM ? tidalLevel(near.port, t) + near.port.meanLevel : null;
}

export function createGaugeClient(
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = (u, i) => fetch(u, i),
  clock: () => number = Date.now
) {
  const kept = new Map<string, { at: number; data: Promise<unknown> }>();
  function get(key: string, url: string, ttl: number): Promise<unknown> {
    const hit = kept.get(key);
    if (hit && clock() - hit.at < ttl) return hit.data;
    const data = fetcher(url, { signal: withTimeout(undefined, 10_000), credentials: 'omit', referrerPolicy: 'origin' }).then((r) => {
      if (!r.ok) throw new Error(`Shom ${r.status}`);
      return r.json() as Promise<unknown>;
    });
    kept.set(key, { at: clock(), data });
    data.catch(() => kept.delete(key));
    return data;
  }
  const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
  return {
    /** The last three hours of the nearest gauge that speaks; null when there is none. */
    async near(lat: number, lon: number): Promise<GaugeReading | null> {
      const near = gaugesNear(parseGauges(await get('list', `${BASE}/service/tidegauges`, 86_400_000)), lat, lon).slice(0, 3);
      const now = Math.floor(clock() / 1000);
      const end = Math.ceil(now / 600) * 600;
      const start = Math.floor(now / 600) * 600 - 3 * 3600;
      for (const found of near) {
        const url = `${BASE}/observation/json/${found.gauge.id}?sources=1&interval=10&dtStart=${iso(start)}&dtEnd=${iso(end)}`;
        const levels = parseLevels(await get(found.gauge.id, url, REFRESH_MS), now);
        const last = levels[levels.length - 1];
        if (last && now - last.time <= HIDE_AFTER_S) return { ...found, levels, last };
      }
      return null;
    }
  };
}

export const tideGauges = createGaugeClient();
