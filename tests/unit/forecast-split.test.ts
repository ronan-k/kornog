import { describe, expect, it } from 'vitest';
import { estimateCost } from '../../src/data/point-client';
import { DEFAULT_UNITS } from '../../src/data/units';
import {
  FORECAST_VARIABLES,
  REST_VARIABLES,
  WIND_VARIABLES,
  dailySummary,
  forecastRestUrl,
  forecastUrl,
  forecastWindUrl,
  mergeForecast,
  prepareMeteogram,
  type ForecastResponse
} from '../../src/panels/meteogram';
import { windUrl as marineWindUrl } from '../../src/panels/marine';

const base = { utc_offset_seconds: 3600, timezone: 'Europe/Paris' };
const wind = { ...base, hourly: { time: [0, 3600, 7200], wind_speed_10m: [5, 6, 7], wind_direction_10m: [270, 280, 290], wind_gusts_10m: [8, 9, 12] } } as unknown as ForecastResponse;
const rest = { ...base, hourly: { time: [0, 3600, 7200], temperature_2m: [5, 6, 7], precipitation: [0, 1, 0], pressure_msl: [1010, 1011, 1012] } } as unknown as ForecastResponse;

describe('forecast request split', () => {
  it('asks for wind, direction and gusts first, and nothing else in that request', () => {
    expect([...WIND_VARIABLES]).toEqual(['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m']);
    const u = new URL(forecastWindUrl(48.38, -4.49));
    expect(u.searchParams.get('hourly')).toBe('wind_speed_10m,wind_direction_10m,wind_gusts_10m');
  });

  it('the second request carries every other variable and no wind', () => {
    const u = new URL(forecastRestUrl(48.38, -4.49));
    const asked = u.searchParams.get('hourly')!.split(',');
    expect(asked.some((v) => v.startsWith('wind_'))).toBe(false);
    expect(asked).toContain('temperature_2m');
    expect(asked).toContain('pressure_msl');
    // Together they still cover everything the meteogram draws
    for (const v of ['temperature_2m', 'dew_point_2m', 'precipitation', 'rain', 'showers', 'cloud_cover_low', 'cloud_cover_mid', 'cloud_cover_high', 'pressure_msl', 'is_day']) {
      expect(REST_VARIABLES).toContain(v);
    }
  });

  it('the wind request is the very one the Mer tab sends, so the two tabs share one call and one cache entry', () => {
    expect(forecastWindUrl(48.38, -4.49)).toBe(marineWindUrl(48.38, -4.49));
  });

  it('each request stays within 10 series, so it costs the floor of one call', () => {
    expect(WIND_VARIABLES.length).toBeLessThanOrEqual(10);
    expect(REST_VARIABLES.length).toBeLessThanOrEqual(10);
    expect(estimateCost({ variables: WIND_VARIABLES.length, days: 16 })).toBeCloseTo(16 / 14, 6);
  });

  it('the single-request URL is still available (offline copies keep working)', () => {
    expect(new URL(forecastUrl(48.38, -4.49)).searchParams.get('hourly')!.split(',').length).toBe(FORECAST_VARIABLES.length);
  });
});

describe('mergeForecast', () => {
  it('with wind only, keeps the time axis and the wind series', () => {
    const m = mergeForecast(wind, null)!;
    expect(m.hourly.time).toEqual([0, 3600, 7200]);
    expect(m.hourly.wind_gusts_10m).toEqual([8, 9, 12]);
    expect(m.hourly.temperature_2m).toBeUndefined();
  });
  it('with both, has every series', () => {
    const m = mergeForecast(wind, rest)!;
    expect(m.hourly.temperature_2m).toEqual([5, 6, 7]);
    expect(m.hourly.wind_speed_10m).toEqual([5, 6, 7]);
  });
  it('with rest only, keeps the rest', () => {
    expect(mergeForecast(null, rest)!.hourly.temperature_2m).toEqual([5, 6, 7]);
  });
  it('returns null when neither has arrived', () => {
    expect(mergeForecast(null, null)).toBeNull();
  });
});

describe('daily summary while only the wind has arrived', () => {
  it('still gives one entry per day with the gust, and no temperature', () => {
    const m = prepareMeteogram(mergeForecast(wind, null)!, { ...DEFAULT_UNITS, speed: 'ms' });
    const days = dailySummary(m, 'Europe/Paris', 3600);
    expect(days).toHaveLength(1);
    expect(days[0].gust).toBeCloseTo(12, 6);
    expect(days[0].min).toBeNull();
  });
});
