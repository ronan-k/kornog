/**
 * Wave height along a route: one small marine request for a few places on it. What is not known
 * stays unknown (null), never flat: the departures that need it are then not recommended.
 */
import { API, buildUrl, estimateCost, type PointClient } from '../../data/point-client';
import { haversine, type LatLon } from '../geo';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
/** Places asked along the route: waves change slowly from one to the next. */
export const MAX_WAVE_POINTS = 12;
/** A harbour or a river the wave model takes for land reads the sea this near, usually rougher. */
const REACH_KM = 15;

export interface RouteWaves {
  /** Wave height (m) at a sample of the route and a time; null when unknown. */
  at: (sampleIndex: number, tMs: number) => number | null;
  stale: boolean;
  fetchedAt: number;
}

/** At most MAX_WAVE_POINTS samples, evenly spread, both ends included. */
export function wavePoints<T extends LatLon>(samples: T[]): T[] {
  if (samples.length <= MAX_WAVE_POINTS) return samples.slice();
  return Array.from({ length: MAX_WAVE_POINTS }, (_, k) => samples[Math.round((k * (samples.length - 1)) / (MAX_WAVE_POINTS - 1))]);
}

interface MarineBlock {
  time?: number[];
  wave_height?: (number | null)[];
}
type Hours = Map<number, number | null>;

const known = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** null when no wave forecast can be had now (network, free quota, no sea there). Aborts still throw. */
export async function fetchRouteWaves(client: PointClient, samples: LatLon[], fromMs: number, toMs: number, nowMs: number, signal?: AbortSignal): Promise<RouteWaves | null> {
  const places = wavePoints(samples);
  if (!places.length) return null;
  const day = (ms: number) => Math.floor(ms / DAY);
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, day(nowMs) - day(fromMs)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, day(toMs) - day(nowMs) + 1));
  const cost = estimateCost({ locations: places.length, variables: 1, days: forecastDays + pastDays });
  if (client.budget.waitFor(cost) > 0) return null;
  const url = buildUrl(API.marine, {
    latitude: places.map((p) => p.lat.toFixed(4)),
    longitude: places.map((p) => p.lon.toFixed(4)),
    hourly: ['wave_height'],
    timeformat: 'unixtime',
    forecast_days: forecastDays,
    past_days: pastDays > 0 ? pastDays : undefined
  });
  try {
    const res = await client.get<{ hourly?: MarineBlock } | { hourly?: MarineBlock }[]>(url, { cost, signal });
    const list = Array.isArray(res.data) ? res.data : [res.data];
    const sea = places.flatMap((p, i) => {
      const b = list[i]?.hourly;
      const wave = b?.wave_height;
      if (!b?.time?.length || !wave?.some(known)) return [];
      return [{ p, hours: new Map(b.time.map((t, k) => [Math.round((t * 1000) / HOUR), wave[k] ?? null])) as Hours }];
    });
    if (!sea.length) return null;
    // Between two places asked, half their distance; beside a place without sea, the reach alone
    const spacing = places.length > 1 ? Math.max(...places.slice(1).map((p, i) => haversine(places[i], p))) : 0;
    const reach = samples.length > places.length ? Math.max(REACH_KM, spacing / 2 + 1) : REACH_KM;
    const nearest = samples.map((s) => {
      const best = sea.map((x) => ({ km: haversine(s, x.p), hours: x.hours })).reduce((m, x) => (x.km < m.km ? x : m));
      return best.km <= reach ? best.hours : null;
    });
    return {
      at: (i, tMs) => nearest[i]?.get(Math.round(tMs / HOUR)) ?? null,
      stale: res.stale,
      fetchedAt: res.fetchedAt
    };
  } catch (e) {
    if (signal?.aborted || (e as { name?: string })?.name === 'AbortError') throw e;
    return null;
  }
}
