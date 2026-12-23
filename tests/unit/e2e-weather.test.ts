import { describe, expect, test } from 'vitest';
import { answer, Unanswerable } from '../e2e/open-meteo';

// The weather the browser tests run on must look like the real service, or they prove nothing.

const NOW = Date.UTC(2026, 11, 23, 16, 20);
type Hourly = Record<string, (number | null)[]>;
type Body = { utc_offset_seconds: number; timezone: string; hourly: Hourly };
const get = (url: string, now = NOW) => answer(`https://${url}`, now);
const forecast = (q: string, now = NOW) => get(`api.open-meteo.com/v1/forecast?timeformat=unixtime&${q}`, now).body as Body;
const BREST = 'latitude=48.38&longitude=-4.49';
const known = (v: (number | null)[]) => v.filter((x): x is number => x !== null);

describe('the weather of the browser tests', () => {
  test('starts at midnight of the place, for the days asked', () => {
    const d = forecast(`${BREST}&hourly=wind_speed_10m&forecast_days=3&past_days=1&timezone=auto`);
    expect([d.timezone, d.utc_offset_seconds]).toEqual(['Europe/Paris', 3600]);
    expect(d.hourly.time).toHaveLength(96);
    expect(d.hourly.time[0]).toBe(Date.UTC(2026, 11, 21, 23) / 1000);
    const dated = forecast(`${BREST}&hourly=wind_speed_10m&start_date=2026-12-20&end_date=2026-12-21`);
    expect([dated.hourly.time[0], dated.hourly.time.length]).toEqual([Date.UTC(2026, 11, 20) / 1000, 48]);
    expect(forecast(`${BREST}&hourly=wind_speed_10m&past_hours=6&forecast_hours=2`).hourly.time.map((t) => (t! - Date.UTC(2026, 11, 23, 16) / 1000) / 3600)).toEqual([-6, -5, -4, -3, -2, -1, 0, 1]);
  });

  test('has an archive of forecasts, asked by dates, from 2022 on', () => {
    const past = (q: string) => get(`historical-forecast-api.open-meteo.com/v1/forecast?timeformat=unixtime&${BREST}&hourly=wind_speed_10m&${q}`);
    expect((past('start_date=2025-06-01&end_date=2025-06-02').body as Body).hourly.wind_speed_10m.filter((v) => v !== null)).toHaveLength(48);
    expect(past('start_date=2021-06-01&end_date=2021-06-02').status).toBe(400);
    expect(() => past('past_days=3')).toThrow(Unanswerable);
  });

  test('is the same on any date, and moderate all along', () => {
    const q = `${BREST}&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation,pressure_msl&wind_speed_unit=kn&forecast_days=10`;
    const a = forecast(q).hourly;
    const b = forecast(q, NOW + 40 * 86_400_000).hourly;
    expect({ ...b, time: 0 }).toEqual({ ...a, time: 0 });
    const wind = known(a.wind_speed_10m);
    expect(Math.min(...wind)).toBeGreaterThan(4);
    expect(Math.max(...wind)).toBeLessThan(25);
    expect(a.wind_gusts_10m.every((g, i) => g! > a.wind_speed_10m[i]!)).toBe(true);
    const wet = known(a.precipitation).filter((x) => x > 0).length;
    expect(wet).toBeGreaterThan(5);
    expect(wet).toBeLessThan(100);
  });

  test('gives each model its own figures until its own end, and the automatic answer is made of them', () => {
    const models = 'meteofrance_arome_seamless,meteofrance_arpege_europe,ecmwf_ifs,gfs_global,gfs_hrrr';
    const h = forecast(`${BREST}&hourly=wind_speed_10m&forecast_days=16&models=${models}`).hourly;
    const of = (m: string) => h[`wind_speed_10m_${m}`];
    const reach = (m: string) => known(of(m)).length;
    expect(reach('meteofrance_arome_seamless')).toBeLessThan(reach('meteofrance_arpege_europe'));
    expect(reach('meteofrance_arpege_europe')).toBeLessThan(reach('ecmwf_ifs'));
    expect(reach('gfs_hrrr')).toBe(0);
    expect(of('ecmwf_ifs').filter((v, i) => v === of('gfs_global')[i]).length).toBeLessThan(20);
    const auto = forecast(`${BREST}&hourly=wind_speed_10m&forecast_days=16`).hourly.wind_speed_10m;
    expect(auto.slice(0, 48)).toEqual(of('meteofrance_arome_seamless').slice(0, 48));
    expect(auto[150]).toBe(of('ecmwf_ifs')[150]);
  });

  test('answers several places in order, and speaks the unit asked', () => {
    const two = forecast('latitude=48.38,43.3&longitude=-4.49,5.3&hourly=wind_speed_10m&wind_speed_unit=ms') as unknown as Body[];
    expect(two).toHaveLength(2);
    expect(two[0].hourly.wind_speed_10m).not.toEqual(two[1].hourly.wind_speed_10m);
    const kn = forecast(`${BREST}&hourly=wind_speed_10m&wind_speed_unit=kn`).hourly.wind_speed_10m[5]!;
    expect(two[0].hourly.wind_speed_10m[5]! * 1.943844).toBeCloseTo(kn, 1);
  });

  test('spreads the members of an ensemble, more with time', () => {
    const h = (get(`ensemble-api.open-meteo.com/v1/ensemble?${BREST}&hourly=wind_speed_10m&models=ecmwf_ifs025&forecast_days=15&wind_speed_unit=kn&timeformat=unixtime`).body as Body).hourly;
    const members = Object.keys(h).filter((k) => k !== 'time');
    expect(members).toHaveLength(51);
    expect(members[50]).toBe('wind_speed_10m_member50');
    const spread = (i: number) => Math.max(...members.map((m) => h[m][i]!)) - Math.min(...members.map((m) => h[m][i]!));
    expect(spread(12)).toBeGreaterThan(0.5);
    expect(spread(200)).toBeGreaterThan(2 * spread(12));
  });

  test('has a tide of two high waters a day in Brest, hardly any in Marseille, and no sea in Lyon', () => {
    const sea = (place: string) => get(`marine-api.open-meteo.com/v1/marine?${place}&hourly=sea_level_height_msl,wave_height,ocean_current_velocity&timeformat=unixtime&forecast_days=16`);
    const range = (v: number[]) => Math.max(...v) - Math.min(...v);
    const brest = (sea(BREST).body as Body).hourly;
    const level = known(brest.sea_level_height_msl);
    expect(range(level.slice(0, 25))).toBeGreaterThan(3);
    // 24 December 2026 is a spring tide: the harmonic tide of the app gives high water at 3 h 42 UTC
    const day = level.slice(24, 36);
    expect(Math.abs(day.indexOf(Math.max(...day)) - 4)).toBeLessThanOrEqual(1);
    expect(level.length).toBeLessThan(known(brest.wave_height).length);
    expect(range(known((sea('latitude=43.3&longitude=5.3').body as Body).hourly.sea_level_height_msl))).toBeLessThan(0.5);
    expect(sea('latitude=45.76&longitude=4.84').status).toBe(400);
  });

  test('counts a request as the free service does', () => {
    expect(get(`api.open-meteo.com/v1/forecast?latitude=48,49&longitude=-4,-5&hourly=wind_speed_10m&forecast_days=16`).headers['x-ratelimit-cost']).toBe(String(2 * (16 / 14)));
  });

  test('refuses what it does not know', () => {
    for (const url of [`api.open-meteo.com/v1/forecast?${BREST}&hourly=snow_depth`, `api.open-meteo.com/v1/forecast?${BREST}&hourly=rain&models=nobody`, `api.open-meteo.com/v1/forecast?${BREST}&daily=rain`, `api.open-meteo.com/v1/gfs?${BREST}`, 'geocoding-api.open-meteo.com/v1/search?name=nowhere&language=fr']) expect(() => get(url), url).toThrow(Unanswerable);
  });
});
