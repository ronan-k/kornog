import { describe, expect, it, vi } from 'vitest';
import { NetworkError, RateLimitedError, UpstreamError, type PointClient } from '../../src/data/point-client';
import { raceGrid, readPast, shifted, streamRequest, windRequest } from '../../src/tools/ideal/wind';
import { answer } from '../e2e/open-meteo';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 23, 18);
const AT = [{ lat: 47.312, lon: -3.417 }, { lat: 47.243, lon: -3.21 }];
const GRID = raceGrid(AT);
const client = (get: (url: string) => unknown, wait = 0) => ({ get: vi.fn(async (url: string) => ({ data: get(url), stale: false, fetchedAt: NOW })), budget: { waitFor: () => wait } }) as unknown as PointClient & { get: ReturnType<typeof vi.fn> };
const served = (url: string) => answer(url, NOW).body;

describe('places asked', () => {
  it('surround the race and are few', () => {
    expect(GRID.lats[0]).toBeLessThan(47.243);
    expect(GRID.lats[GRID.lats.length - 1]).toBeGreaterThan(47.312);
    expect(GRID.lats.length * GRID.lons.length).toBeLessThanOrEqual(9);
    const wide = raceGrid([{ lat: 47, lon: -5 }, { lat: 49, lon: -2 }]);
    expect(wide.lats.length * wide.lons.length).toBe(16);
  });
  it('say no more than a tenth of a degree of where she was', () => {
    for (const v of [GRID.lats[0], GRID.lats[GRID.lats.length - 1], GRID.lons[0], GRID.lons[GRID.lons.length - 1]]) expect(Math.abs(v * 10 - Math.round(v * 10))).toBeLessThan(1e-6);
  });
});

describe('the request', () => {
  it('goes to the forecast for the last three months, to its archive before', () => {
    const host = (ago: number) => new URL(windRequest(GRID, NOW - ago * DAY, NOW - ago * DAY + 3_600_000, NOW).url).hostname;
    expect(host(2)).toBe('api.open-meteo.com');
    expect(host(89)).toBe('api.open-meteo.com');
    expect(host(120)).toBe('historical-forecast-api.open-meteo.com');
  });
  it('asks the days of the race and costs one call a place', () => {
    const { url, cost } = windRequest(GRID, NOW - 5 * DAY, NOW - 4 * DAY, NOW);
    const q = new URL(url).searchParams;
    expect([q.get('start_date'), q.get('end_date'), q.get('cell_selection'), q.get('wind_speed_unit')]).toEqual(['2026-12-18', '2026-12-19', 'sea', 'kn']);
    expect(cost).toBe(GRID.lats.length * GRID.lons.length);
    expect(streamRequest(GRID, NOW - DAY, NOW).cost).toBe(cost);
  });
});

describe('the past', () => {
  it.each([3, 200])('comes back as grids, %i days ago', async (ago) => {
    const c = client(served);
    const p = await readPast(c, GRID, NOW - ago * DAY, NOW - ago * DAY + 5 * 3_600_000, NOW);
    expect(p.ok && p.wind.series.length).toBe(GRID.lats.length * GRID.lons.length);
    expect(p.ok && p.stream).toBeTruthy();
    expect(c.get).toHaveBeenCalledTimes(2);
  });
  it('goes without the stream when the quota is short or the ocean model fails', async () => {
    const c = client(served, 20);
    expect(await readPast(c, GRID, NOW - DAY, NOW, NOW)).toMatchObject({ ok: true, stream: null });
    expect(c.get).toHaveBeenCalledTimes(1);
    const broken = client((u) => { if (u.includes('marine')) throw new Error('down'); return served(u); });
    expect(await readPast(broken, GRID, NOW - DAY, NOW, NOW)).toMatchObject({ ok: true, stream: null });
  });
  it.each([
    ['quota', new RateLimitedError(3600)],
    // The quota of the day, refused without a delay: the client counts 60 s
    ['quota', new RateLimitedError(60, false, NOW + 6 * 3_600_000)],
    ['offline', new NetworkError('x')],
    ['no-wind', new UpstreamError(400, 'x')],
    // Down, or « too many concurrent requests »: a minute later it answers
    ['slow', new UpstreamError(503, 'x')],
    ['slow', new RateLimitedError(60)]
  ])('says why it has no wind: %s', async (why, e) => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(why !== 'offline');
    expect(await readPast(client(() => { throw e; }), GRID, NOW - DAY, NOW, NOW)).toEqual({ ok: false, why });
  });
  it('does not blame the connection for a service that is silent', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    expect(await readPast(client(() => { throw new NetworkError('x'); }), GRID, NOW - DAY, NOW, NOW)).toEqual({ ok: false, why: 'slow' });
  });
  it('leaves the archive the minute it takes the first time a day is asked, and only the archive', async () => {
    const past = client(served);
    await readPast(past, GRID, NOW - 200 * DAY, NOW - 200 * DAY, NOW);
    const patience = (c: typeof past, host: string) => c.get.mock.calls.find(([u]) => u.includes(host))![1].timeoutMs;
    expect(patience(past, 'historical')).toBeGreaterThanOrEqual(60_000);
    const recent = client(served);
    await readPast(recent, GRID, NOW - DAY, NOW, NOW);
    expect(patience(recent, '//api.')).toBeUndefined();
  });
  it('has none before the archive, and asks nothing', async () => {
    const c = client(served);
    expect(await readPast(c, GRID, Date.UTC(2020, 5, 1), Date.UTC(2020, 5, 1, 6), NOW)).toEqual({ ok: false, why: 'no-wind' });
    expect(c.get).not.toHaveBeenCalled();
  });
  it('is not taken for a wind when the figures are missing', async () => {
    const empty = { hourly: { time: [1, 2], wind_speed_10m: [null, null], wind_direction_10m: [null, null] } };
    expect(await readPast(client(() => GRID.lats.flatMap(() => GRID.lons.map(() => empty))), GRID, NOW - DAY, NOW, NOW)).toEqual({ ok: false, why: 'no-wind' });
  });
});

it('a weaker wind never goes under zero and a missing hour stays missing', () => {
  const g = { lats: [0, 1], lons: [0, 1], series: [{ timesMs: [0, 1, 2], speedKn: [1, null, 9], dir: [0, 0, 0] }] };
  expect(shifted(g, -1.5).series[0]!.speedKn).toEqual([0, null, 7.5]);
});
