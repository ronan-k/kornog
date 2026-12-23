/**
 * The small wind-only forecast request: mean wind, direction and gusts. It goes out before anything
 * else on the point panel, and the Mer tab sends the very same URL, so both tabs share one call
 * (and one cache entry) instead of paying for it twice.
 */
import { L, LOCALE } from '../i18n';
import { API, buildUrl } from './point-client';

export const WIND_VARIABLES = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'] as const;
export const WIND_DAYS = 16;
/**
 * Under way without network, the forecast kept for a place this near the boat will do: about a cell
 * of the coarser models. The screen then says how far it is.
 */
export const NEAR_KM = 10;

/** « du 22 décembre à 06:00, à 3 NM d’ici »: what an answer kept on the device is worth. */
export function keptText({ fetchedAt, awayKm }: { fetchedAt: number; awayKm?: number }): string {
  const nm = awayKm === undefined ? 0 : Math.round(awayKm / 1.852);
  const when = keptFmt.format(fetchedAt);
  return L(`du ${when}${nm ? `, à ${nm}\u00a0NM d’ici` : ''}`, `of ${when}${nm ? `, ${nm}\u00a0NM from here` : ''}`);
}
const keptFmt = new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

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
