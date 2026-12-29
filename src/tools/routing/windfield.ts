/**
 * The wind field for isochrone routing: ONE multi-location Open-Meteo call over a coarse grid of
 * the route's bounding box (hourly 10 m wind and gusts in knots), its cost reserved by the client budget,
 * plus the limits that keep a routing request inside the free tier.
 */
import { L } from '../../i18n';
import { API, buildUrl, estimateCost, type PointClient } from '../../data/point-client';
import { KM_PER_NM } from '../geo';
import { lonWithin180, seriesFromBlock, type HourlyBlockLike, type WindGridData } from './wind';

/** Longest route the optimiser accepts, nautical miles: beyond, a route is told as a crossing (ocean.ts). */
export const ROUTING_MAX_NM = 1000;
/** Up to this length the optimised route is computed without being asked: longer ones take time and battery, NM. */
export const ROUTING_SHORT_NM = 300;
/**
 * Days planned after departure: five for a short passage, more for a long one, never past two weeks,
 * up to which a place of the grid costs the free tier no more.
 */
export const routingDays = (distKm: number): number => Math.min(13, Math.max(5, Math.ceil(distKm / KM_PER_NM / 90) + 1));
/** Places of the wind grid: twice as many over a long passage, so that they are not twice as far apart. */
export const routingLocations = (distKm: number): number => (distKm / KM_PER_NM > ROUTING_SHORT_NM ? 50 : 25);
const DAY = 86_400_000;
const MAX_FORECAST_DAYS = 16;
const MAX_PAST_DAYS = 92;
const HOURLY = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;

export class RoutingDataError extends Error {
  name = 'RoutingDataError';
}

const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;

/** A French refusal when the route is too long or too far ahead, else null. */
export function routingLimitMessage(distKm: number, departureMs: number, nowMs: number): string | null {
  if (distKm / KM_PER_NM > ROUTING_MAX_NM) return L(`Trajet trop long pour le routage optimisé : ${ROUTING_MAX_NM} NM au plus (ici ${Math.round(distKm / KM_PER_NM)} NM), afin de rester dans le quota gratuit des prévisions.`, `Passage too long for optimised routing: ${ROUTING_MAX_NM} NM at most (here ${Math.round(distKm / KM_PER_NM)} NM), to stay within the free forecast quota.`);
  const endMs = departureMs + routingDays(distKm) * DAY;
  if (Math.round((dayStart(endMs) - dayStart(nowMs)) / DAY) + 1 > MAX_FORECAST_DAYS) return L('Départ trop éloigné : la prévision ne couvre pas assez de jours après cette date.', 'Departure too far ahead: the forecast does not cover enough days after that date.');
  return null;
}

export function windGridRequest(grid: { lats: number[]; lons: number[] }, fromMs: number, toMs: number, nowMs: number): { url: string; cost: number; days: number } {
  const lat: string[] = [];
  const lon: string[] = [];
  for (const la of grid.lats)
    for (const lo of grid.lons) {
      lat.push(la.toFixed(4));
      lon.push(lonWithin180(lo).toFixed(4));
    }
  const today = dayStart(nowMs);
  const pastDays = Math.min(MAX_PAST_DAYS, Math.max(0, Math.round((today - dayStart(fromMs)) / DAY)));
  const forecastDays = Math.min(MAX_FORECAST_DAYS, Math.max(1, Math.round((dayStart(toMs) - today) / DAY) + 1));
  const url = buildUrl(API.forecast, {
    latitude: lat,
    longitude: lon,
    hourly: [...HOURLY],
    wind_speed_unit: 'kn',
    timeformat: 'unixtime',
    forecast_days: forecastDays,
    past_days: pastDays > 0 ? pastDays : undefined
  });
  return { url, cost: estimateCost({ locations: lat.length, variables: HOURLY.length, days: forecastDays + pastDays }), days: forecastDays + pastDays };
}

export interface WindGridFetch {
  data: WindGridData;
  stale: boolean;
  fetchedAt: number;
}

export async function fetchWindGrid(client: PointClient, grid: { lats: number[]; lons: number[] }, fromMs: number, toMs: number, nowMs: number, signal?: AbortSignal): Promise<WindGridFetch> {
  const { url, cost } = windGridRequest(grid, fromMs, toMs, nowMs);
  const res = await client.get<{ hourly?: HourlyBlockLike } | { hourly?: HourlyBlockLike }[]>(url, { cost, signal });
  const list = Array.isArray(res.data) ? res.data : [res.data];
  const series = list.map((l) => seriesFromBlock(l?.hourly, 1));
  if (series.length !== grid.lats.length * grid.lons.length || series.some((s) => !s)) throw new RoutingDataError(L('La prévision de vent est incomplète sur la zone : le routage ne peut pas être calculé.', 'The wind forecast is incomplete over the area: the routing cannot be calculated.'));
  return { data: { lats: grid.lats, lons: grid.lons, series }, stale: res.stale, fetchedAt: res.fetchedAt };
}
