/**
 * The wind and the stream there were over a race: one request each to Open-Meteo, for the days of the
 * race and a few places round it, rounded to the tenth of a degree. The forecast service answers for
 * the last three months, the historical one (same questions, same answers) for what is older.
 */
import { API, buildUrl, estimateCost, NetworkError, RateLimitedError, UpstreamError, type PointClient } from '../../data/point-client';
import type { LatLon } from '../geo';
import { currentSeriesFromBlock, type CurrentGridData } from '../routing/current';
import { seriesFromBlock, type HourlyBlockLike, type WindGridData } from '../routing/wind';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The forecast service goes back 92 days; a margin for the change of day. */
const RECENT_MS = 90 * DAY;
/** The archive of forecasts begins « around 2022 »; the French models at the end of that year. */
export const ARCHIVE_FROM = Date.UTC(2022, 0, 1);
/** Degrees between two places asked, about 20 km north to south. */
const SPACING = 0.2;
const MAX_SIDE = 4;
/** Measured: 36 s the first time a day is asked of the archive, 0.3 s afterwards. */
const ARCHIVE_TIMEOUT_MS = 90_000;
/** The past does not change; that of this morning still may. */
const TTL_MS = DAY;

export interface Grid {
  lats: number[];
  lons: number[];
}

/** Two to four places a side round the track, with room for a route that goes wider. */
export function raceGrid(points: LatLon[]): Grid {
  const axis = (v: number[]): number[] => {
    const [lo, hi] = [Math.min(...v), Math.max(...v)];
    const pad = Math.max(0.05, 0.25 * (hi - lo));
    const [a, b] = [Math.floor((lo - pad) * 10 + 1e-6) / 10, Math.ceil((hi + pad) * 10 - 1e-6) / 10];
    const n = Math.min(MAX_SIDE, Math.max(2, Math.round((b - a) / SPACING) + 1));
    return Array.from({ length: n }, (_, i) => Math.round((a + ((b - a) * i) / (n - 1)) * 1e4) / 1e4);
  };
  return { lats: axis(points.map((p) => p.lat)), lons: axis(points.map((p) => p.lon)) };
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function request(base: string, hourly: string[], g: Grid, from: number, to: number, more: Record<string, string> = {}): { url: string; cost: number } {
  const at = g.lats.flatMap((lat) => g.lons.map((lon) => ({ lat, lon })));
  const [start, end] = [day(from), day(to)];
  const url = buildUrl(base, { latitude: at.map((p) => p.lat), longitude: at.map((p) => p.lon), hourly, wind_speed_unit: 'kn', timeformat: 'unixtime', start_date: start, end_date: end, ...more });
  return { url, cost: estimateCost({ locations: at.length, variables: hourly.length, days: Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1 }) };
}

export const fromArchive = (from: number, now: number): boolean => now - from >= RECENT_MS;
/** On the coast the nearest cell is often on land, where the wind is weaker. */
export const windRequest = (g: Grid, from: number, to: number, now: number) => request(fromArchive(from, now) ? API.pastForecast : API.forecast, ['wind_speed_10m', 'wind_direction_10m'], g, from, to, { cell_selection: 'sea' });
export const streamRequest = (g: Grid, from: number, to: number) => request(API.marine, ['ocean_current_velocity', 'ocean_current_direction'], g, from, to);

export type PastRefusal = 'no-wind' | 'quota' | 'offline' | 'slow';
export type Past = { ok: true; wind: WindGridData; stream: CurrentGridData | null } | { ok: false; why: PastRefusal };

type Block = { hourly?: HourlyBlockLike & Parameters<typeof currentSeriesFromBlock>[0] };

/** The wind there was, and the stream when the quota lets it through at once. */
export async function readPast(client: PointClient, g: Grid, from: number, to: number, now: number, signal?: AbortSignal): Promise<Past> {
  if (from < ARCHIVE_FROM) return { ok: false, why: 'no-wind' };
  const ask = async ({ url, cost }: { url: string; cost: number }, timeoutMs?: number): Promise<Block[]> => {
    const { data } = await client.get<Block | Block[]>(url, { cost, signal, ttlMs: TTL_MS, timeoutMs });
    return Array.isArray(data) ? data : [data];
  };
  const n = g.lats.length * g.lons.length;
  const wind = windRequest(g, from, to, now);
  const stream = streamRequest(g, from, to);
  const spare = client.budget.waitFor(wind.cost + stream.cost) === 0;
  const streams = spare ? ask(stream).catch(() => null) : Promise.resolve(null);
  let winds: Block[];
  try {
    winds = await ask(wind, fromArchive(from, now) ? ARCHIVE_TIMEOUT_MS : undefined);
  } catch (e) {
    signal?.throwIfAborted();
    // The archive answers late at times, and refuses several questions at once: neither the quota nor the network
    if (e instanceof RateLimitedError) return { ok: false, why: e.until !== undefined || e.retryAfterSeconds > 60 ? 'quota' : 'slow' };
    if (e instanceof NetworkError) return { ok: false, why: navigator.onLine ? 'slow' : 'offline' };
    return { ok: false, why: e instanceof UpstreamError && e.status >= 500 ? 'slow' : 'no-wind' };
  }
  const series = winds.map((b) => seriesFromBlock(b?.hourly, 1));
  if (series.length !== n || series.some((s) => !s)) return { ok: false, why: 'no-wind' };
  const found = (await streams)?.map((b) => currentSeriesFromBlock(b?.hourly));
  signal?.throwIfAborted();
  return { ok: true, wind: { ...g, series }, stream: found?.length === n && found.some((s) => s) ? { ...g, series: found } : null };
}

/** The same wind, some knots stronger or weaker. */
export const shifted = (w: WindGridData, kn: number): WindGridData => ({ ...w, series: w.series.map((s) => s && { ...s, speedKn: s.speedKn.map((v) => (v === null ? null : Math.max(0, v + kn))) }) });
