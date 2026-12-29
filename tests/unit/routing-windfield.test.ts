import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../../src/data/cache';
import { PointClient } from '../../src/data/point-client';
import { KM_PER_NM } from '../../src/tools/geo';
import { currentGridRequest } from '../../src/tools/routing/current';
import { fetchWindGrid, routingLimitMessage, ROUTING_MAX_NM, routingDays, routingLocations, windGridRequest } from '../../src/tools/routing/windfield';

const H = 3_600_000;
const DAY = 24 * H;
const NOW = Date.UTC(2026, 11, 19, 9, 30);
const DEP = Date.UTC(2026, 11, 19, 10, 0);
const grid = { lats: [47, 48], lons: [-4, -3, -2] };

class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string) {
    return this.m.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
}

function location(speed: number) {
  const time = Array.from({ length: 6 }, (_, i) => (DEP + i * H) / 1000);
  return { hourly: { time, wind_speed_10m: time.map(() => speed), wind_direction_10m: time.map(() => 270) } };
}

function makeClient(respond: (url: string) => unknown) {
  const urls: string[] = [];
  const client = new PointClient({
    cache: new MemoryCache(),
    storage: new MemStorage(),
    now: () => NOW,
    fetcher: async (url) => {
      urls.push(url);
      return new Response(JSON.stringify(respond(url)), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  return { client, urls };
}

describe('windGridRequest', () => {
  it('is one multi-location call for hourly wind and gusts in knots, with its estimated cost', () => {
    const r = windGridRequest(grid, DEP, DEP + 2 * DAY, NOW);
    const u = new URL(r.url);
    expect(u.searchParams.get('latitude')!.split(',')).toHaveLength(6);
    expect(u.searchParams.get('longitude')!.split(',')).toHaveLength(6);
    expect(u.searchParams.get('hourly')).toBe('wind_speed_10m,wind_direction_10m,wind_gusts_10m');
    expect(u.searchParams.get('wind_speed_unit')).toBe('kn');
    expect(u.searchParams.get('timeformat')).toBe('unixtime');
    expect(Number(u.searchParams.get('forecast_days'))).toBe(3);
    expect(r.cost).toBe(6);
  });
  it('lists the locations row by row from the south', () => {
    const u = new URL(windGridRequest(grid, DEP, DEP + DAY, NOW).url);
    expect(u.searchParams.get('latitude')).toBe('47.0000,47.0000,47.0000,48.0000,48.0000,48.0000');
    expect(u.searchParams.get('longitude')).toBe('-4.0000,-3.0000,-2.0000,-4.0000,-3.0000,-2.0000');
  });
  it('writes every longitude within 180 degrees when the grid runs past the meridian', () => {
    const across = { lats: [-18, -17], lons: [179, 180, 181.25] };
    for (const { url } of [windGridRequest(across, DEP, DEP + DAY, NOW), currentGridRequest(across, DEP, DEP + DAY, NOW)])
      expect(new URL(url).searchParams.get('longitude')).toBe('179.0000,180.0000,-178.7500,179.0000,180.0000,-178.7500');
  });
});

describe('fetchWindGrid', () => {
  it('sends one request and returns one series per node, in knots', async () => {
    const { client, urls } = makeClient(() => Array.from({ length: 6 }, (_, i) => location(5 + i)));
    const r = await fetchWindGrid(client, grid, DEP, DEP + 5 * H, NOW);
    expect(urls).toHaveLength(1);
    expect(r.data.series).toHaveLength(6);
    expect(r.data.series[2]!.speedKn[0]).toBeCloseTo(7, 9);
    expect(r.data.lats).toEqual([47, 48]);
    expect(r.stale).toBe(false);
  });
  it('reserves the cost in the client budget', async () => {
    const { client } = makeClient(() => Array.from({ length: 6 }, () => location(5)));
    await fetchWindGrid(client, grid, DEP, DEP + 5 * H, NOW);
    expect(client.budget.used(60_000)).toBeGreaterThanOrEqual(6);
  });
  it('fails clearly when a node comes back without wind', async () => {
    const { client } = makeClient(() => [...Array.from({ length: 5 }, () => location(5)), { hourly: { time: [] } }]);
    await expect(fetchWindGrid(client, grid, DEP, DEP + 5 * H, NOW)).rejects.toThrow(/vent/i);
  });
});

describe('routingLimitMessage', () => {
  it('accepts a regatta-size route', () => {
    expect(routingLimitMessage(120 * KM_PER_NM, DEP, NOW)).toBeNull();
  });
  it('accepts a passage of some hundreds of miles', () => {
    expect(routingLimitMessage(481 * KM_PER_NM, DEP, NOW)).toBeNull();
  });
  it('refuses a crossing, saying how far it goes', () => {
    const m = routingLimitMessage((ROUTING_MAX_NM + 1) * KM_PER_NM, DEP, NOW);
    expect(m).toMatch(/1000 NM/);
  });
  it('refuses a departure too far ahead for the forecast window', () => {
    const m = routingLimitMessage(50 * KM_PER_NM, NOW + 14 * DAY, NOW);
    expect(m).toMatch(/prévision/i);
  });
  it('plans more days for a longer passage, at no more cost a place', () => {
    expect(routingDays(150 * KM_PER_NM)).toBe(5);
    expect(routingDays(300 * KM_PER_NM)).toBe(5);
    expect(routingDays(481 * KM_PER_NM)).toBe(7);
    expect(routingDays(ROUTING_MAX_NM * KM_PER_NM)).toBe(13);
    const grid = { lats: Array.from({ length: 5 }, (_, i) => i), lons: Array.from({ length: 10 }, (_, i) => i) };
    const longest = windGridRequest(grid, DEP, DEP + routingDays(ROUTING_MAX_NM * KM_PER_NM) * DAY, DEP);
    expect(routingLocations(481 * KM_PER_NM)).toBe(50);
    expect(routingLocations(300 * KM_PER_NM)).toBe(25);
    expect(longest.cost).toBe(50);
  });
});
