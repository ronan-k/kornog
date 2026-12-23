/**
 * Forecast of the home port and the favourites in two requests, one for the weather and one for the
 * sea, each with every spot in it. The service bills each spot as one call either way, and any
 * number of days up to 14 the same; what is saved is the wait and the connections.
 */
import type { TableResponse } from '../panels/table-model';
import { API, buildUrl, estimateCost, UpstreamError, type PointClient, type Result } from './point-client';

export interface Spot {
  name: string;
  lat: number;
  lon: number;
  region?: string;
}
/** One spot's answer. */
export type SpotResponse = TableResponse & { hourly: Record<string, (number | null)[]> };

const WEATHER = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'temperature_2m', 'precipitation', 'is_day'] as const;
const SEA = ['wave_height', 'wave_period', 'wave_direction', 'sea_level_height_msl'] as const;
/** Far enough for the coming weekend from any day. */
const DAYS = 10;
const TTL_MS = 60 * 60_000;
/** Spots in one request: each is a billed call, twice. */
export const MAX_SPOTS = 20;

const same = (a: Spot, b: Spot) => Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lon - b.lon) < 1e-4;

/** The home port first, then the favourites, without the one that is the home port. */
export function spotList(home: Spot | null, favourites: readonly Spot[]): Spot[] {
  const rest = favourites.filter((f) => !home || !same(f, home));
  return [...(home ? [home] : []), ...rest].slice(0, MAX_SPOTS);
}

const url = (base: string, hourly: readonly string[], spots: readonly Spot[]) =>
  buildUrl(base, {
    latitude: spots.map((s) => s.lat.toFixed(4)),
    longitude: spots.map((s) => s.lon.toFixed(4)),
    hourly: [...hourly],
    forecast_days: DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
const weatherUrl = (spots: readonly Spot[]) => url(API.forecast, WEATHER, spots);
const seaUrl = (spots: readonly Spot[]) => url(API.marine, SEA, spots);

type Raw = SpotResponse | SpotResponse[];

/** One answer per spot, in order. Anything else is refused: a wind must never land on another place. */
function perSpot(r: Result<Raw>, spots: readonly Spot[]): Result<SpotResponse[]> {
  const list = Array.isArray(r.data) ? r.data : [r.data];
  if (list.length !== spots.length || list.some((x) => !x?.hourly?.time)) throw new UpstreamError(200, 'unexpected answer');
  return { ...r, data: list };
}
/** No wave height at all: there is no sea there. */
function withSea(r: Result<SpotResponse[]>): Result<(SpotResponse | null)[]> {
  return { ...r, data: r.data.map((x) => (x.hourly.wave_height?.some((v) => typeof v === 'number') ? x : null)) };
}

export interface SpotsAnswer {
  weather: Result<SpotResponse[]>;
  sea: Result<(SpotResponse | null)[]> | null;
}

export function fetchSpots(client: Pick<PointClient, 'get'>, spots: readonly Spot[]): { weather: Promise<SpotsAnswer['weather']>; sea: Promise<NonNullable<SpotsAnswer['sea']>> } {
  const cost = (variables: number) => estimateCost({ locations: spots.length, variables, days: DAYS });
  return {
    weather: client.get<Raw>(weatherUrl(spots), { cost: cost(WEATHER.length), ttlMs: TTL_MS }).then((r) => perSpot(r, spots)),
    sea: client
      .get<Raw>(seaUrl(spots), { cost: cost(SEA.length), ttlMs: TTL_MS })
      .then((r) => withSea(perSpot(r, spots)))
      .catch((e: unknown) => {
        // A single place inland can be refused: that is « no sea here », not a failure
        if (e instanceof UpstreamError && e.status >= 400 && e.status < 500 && spots.length === 1) return { data: [null], stale: false, fetchedAt: Date.now() };
        throw e;
      })
  };
}

/** The last copy, however old, without any request: shown at once, dated, while the new one comes. */
export async function peekSpots(client: Pick<PointClient, 'peek'>, spots: readonly Spot[]): Promise<SpotsAnswer | null> {
  try {
    const [weather, sea] = await Promise.all([client.peek<Raw>(weatherUrl(spots)), client.peek<Raw>(seaUrl(spots))]);
    return weather ? { weather: perSpot(weather, spots), sea: sea ? withSea(perSpot(sea, spots)) : null } : null;
  } catch {
    return null;
  }
}
