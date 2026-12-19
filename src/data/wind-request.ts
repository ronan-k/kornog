/**
 * The small wind-only forecast request: mean wind, direction and gusts. It goes out before anything
 * else on the point panel, and the Mer tab sends the very same URL, so both tabs share one call
 * (and one cache entry) instead of paying for it twice.
 */
import { API, buildUrl } from './point-client';

export const WIND_VARIABLES = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;
export const WIND_DAYS = 16;

export function forecastWindUrl(lat: number, lon: number): string {
  return buildUrl(API.forecast, {
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    hourly: [...WIND_VARIABLES],
    forecast_days: WIND_DAYS,
    timezone: 'auto',
    wind_speed_unit: 'ms',
    timeformat: 'unixtime'
  });
}
