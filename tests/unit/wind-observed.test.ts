import { describe, expect, it, vi } from 'vitest';
import {
  HIDE_AFTER_S,
  STALE_AFTER_S,
  compareWithForecast,
  createObservationClient,
  dedupe,
  forecastAt,
  nearestStations,
  parseHistory,
  parseStations,
  thin,
  type Station
} from '../../src/data/observations';

const NOW = 1_798_016_400;
const raw = (id: string, over: Record<string, unknown> = {}, last: Record<string, unknown> = {}) => ({
  _id: id,
  alt: 8,
  peak: false,
  name: `Name ${id}`,
  short: `Short ${id}`,
  tz: 'Europe/Paris',
  'pv-name': 'openwindmap.org',
  loc: { type: 'Point', coordinates: [-3.12, 47.55] },
  last: { _id: NOW - 300, 'w-dir': 225, 'w-avg': 18, 'w-max': 27, ...last },
  ...over
});

const station = (over: Partial<Station> = {}): Station => ({ id: 'a', name: 'A', provider: 'openwindmap', lat: 47.55, lon: -3.12, alt: 8, peak: false, tz: 'Europe/Paris', time: NOW - 300, direction: 225, speed: 5, gust: 7, ...over });

describe('reading the stations', () => {
  it('turns km/h into m/s and keeps the direction the wind comes from', () => {
    const [s] = parseStations([raw('pioupiou-1')], NOW);
    expect(s.speed).toBeCloseTo(5, 5);
    expect(s.gust).toBeCloseTo(7.5, 5);
    expect(s.direction).toBe(225);
    expect(s).toMatchObject({ id: 'pioupiou-1', provider: 'openwindmap', lat: 47.55, lon: -3.12, alt: 8, time: NOW - 300, name: 'Short pioupiou-1' });
  });

  it('keeps only the providers whose data may be reused', () => {
    const list = [raw('holfuy-1', { 'pv-name': 'holfuy.com' }), raw('x-1', { 'pv-name': 'unknown.example' }), raw('ffvl-1', { 'pv-name': 'ffvl.fr' }), raw('metar-LFRH', { 'pv-name': 'aviationweather.gov' }), raw('meteoswiss-GVE', { 'pv-name': 'meteoswiss.ch' })];
    expect(parseStations(list, NOW).map((s) => s.provider)).toEqual(['ffvl', 'metar', 'meteoswiss']);
  });

  it('rejects absurd values instead of showing them', () => {
    const bad = [
      raw('a', {}, { 'w-avg': -1 }),
      raw('b', {}, { 'w-avg': 400 }),
      raw('c', {}, { 'w-avg': 'fort' }),
      raw('d', {}, { 'w-avg': null }),
      raw('e', {}, { _id: NOW + 3600 }),
      raw('f', {}, { _id: null }),
      raw('g', { loc: { coordinates: [200, 47] } }),
      raw('h', { loc: undefined }),
      raw('i', { last: undefined }),
      null,
      'x'
    ];
    expect(parseStations(bad, NOW)).toEqual([]);
    expect(parseStations({ detail: 'error' }, NOW)).toEqual([]);
  });

  it('a bad gust or direction is unknown, never zero', () => {
    const [a, b, c] = parseStations([raw('a', {}, { 'w-max': 3, 'w-dir': 512 }), raw('b', {}, { 'w-max': 900, 'w-dir': null }), raw('c', { alt: null }, { 'w-max': undefined })], NOW);
    expect([a.gust, a.direction]).toEqual([null, null]);
    expect([b.gust, b.direction]).toEqual([null, null]);
    expect([c.gust, c.alt]).toEqual([null, null]);
  });

  it('a measure older than two hours is not shown at all', () => {
    expect(HIDE_AFTER_S).toBe(7200);
    expect(STALE_AFTER_S).toBe(1800);
    expect(parseStations([raw('a', {}, { _id: NOW - 7201 }), raw('b', {}, { _id: NOW - 3600 })], NOW).map((s) => s.id)).toEqual(['b']);
  });

  it('reads the last hours oldest first and drops what is absurd', () => {
    const h = parseHistory([{ _id: NOW - 60, 'w-dir': 200, 'w-avg': 36, 'w-max': 54 }, { _id: NOW - 660, 'w-dir': 190, 'w-avg': -4, 'w-max': 5 }, { _id: NOW - 1260, 'w-dir': 190, 'w-avg': 18 }], NOW);
    expect(h).toEqual([
      { time: NOW - 1260, speed: 5, gust: null, direction: 190 },
      { time: NOW - 60, speed: 10, gust: 15, direction: 200 }
    ]);
  });
});

describe('merging and choosing', () => {
  it('two stations on the same spot are one, the freshest', () => {
    const merged = dedupe([station({ id: 'ffvl-41', time: NOW - 900 }), station({ id: 'pioupiou-1491', lat: 47.5501, time: NOW - 200 }), station({ id: 'far', lat: 47.6 })]);
    expect(merged.map((s) => s.id)).toEqual(['pioupiou-1491', 'far']);
  });

  it('nearest useful first: a stale or high station gives way to a fresh one at sea level a little farther', () => {
    const list = [
      station({ id: 'stale', lat: 47.56, time: NOW - 3000 }),
      station({ id: 'summit', lat: 47.57, alt: 900 }),
      station({ id: 'good', lat: 47.62 }),
      station({ id: 'other', lat: 47.7 }),
      station({ id: 'too-far', lat: 49 })
    ];
    const out = nearestStations(list, { lat: 47.55, lon: -3.12 }, NOW);
    expect(out.map((s) => s.id)).toEqual(['good', 'stale', 'other']);
    expect(out[0].km).toBeCloseTo(7.8, 0);
    expect(out[0].stale).toBe(false);
    expect(out[1].stale).toBe(true);
    expect(out[1].ageS).toBe(3000);
  });

  it('labels a station high up', () => {
    const [s] = nearestStations([station({ alt: 420 })], { lat: 47.55, lon: -3.12 }, NOW);
    expect(s.high).toBe(true);
    expect(nearestStations([station({ peak: true })], { lat: 47.55, lon: -3.12 }, NOW)[0].high).toBe(true);
  });

  it('thins a wide view: no two arrows closer than the spacing, the freshest kept', () => {
    const at = (s: Station) => ({ x: s.lon * 100, y: 0 });
    const list = [station({ id: 'old', lon: 0, time: NOW - 900 }), station({ id: 'new', lon: 0.2 }), station({ id: 'apart', lon: 2 })];
    expect(thin(list, at, 56).map((s) => s.id).sort()).toEqual(['apart', 'new']);
  });
});

describe('forecast against observation', () => {
  const series = { time: [NOW - 3600, NOW, NOW + 3600], speed: [4, 6, null] };
  it('reads the forecast at the hour of the measure, between two hours', () => {
    expect(forecastAt(series, NOW - 1800)).toBeCloseTo(5);
    expect(forecastAt(series, NOW)).toBe(6);
    expect(forecastAt(series, NOW + 1800)).toBeNull();
    expect(forecastAt(series, NOW - 9000)).toBeNull();
  });
  it('says stronger, weaker or as forecast, from 3 knots of difference', () => {
    expect(compareWithForecast(8, 6)).toBe('stronger');
    expect(compareWithForecast(4, 6)).toBe('weaker');
    expect(compareWithForecast(6.8, 6)).toBe('as-forecast');
    expect(compareWithForecast(8, null)).toBeNull();
  });
});

describe('the client', () => {
  const answer = (body: unknown) => vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(body), { status: 200 }));

  it('asks around a point rounded to about 10 km, never the exact position', async () => {
    const fetcher = answer([raw('pioupiou-1')]);
    const client = createObservationClient(fetcher, () => NOW * 1000);
    await client.around(47.55391, -3.12847);
    const url = new URL(fetcher.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe('https://winds.mobi/api/2.3/stations/');
    expect(url.searchParams.get('near-lat')).toBe('47.6');
    expect(url.searchParams.get('near-lon')).toBe('-3.1');
    expect(url.searchParams.getAll('keys')).toContain('last.w-avg');
  });

  it('keeps an answer five minutes and shares a request in flight', async () => {
    let now = NOW * 1000;
    const fetcher = answer([raw('pioupiou-1')]);
    const client = createObservationClient(fetcher, () => now);
    await Promise.all([client.around(47.55, -3.12), client.around(47.56, -3.13)]);
    now += 299_000;
    await client.around(47.55, -3.12);
    expect(fetcher).toHaveBeenCalledTimes(1);
    now += 2000;
    await client.around(47.55, -3.12);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('a failure is an error, not an empty sea, and is not kept', async () => {
    const fetcher = vi.fn(async () => new Response('no', { status: 503 }));
    const client = createObservationClient(fetcher, () => NOW * 1000);
    await expect(client.around(47, -3)).rejects.toThrow();
    await expect(client.around(47, -3)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('gives the nearest fresh observation, never a stale one', async () => {
    const client = createObservationClient(answer([raw('pioupiou-1', {}, { _id: NOW - 3000 }), raw('pioupiou-2', { loc: { coordinates: [-3.12, 47.62] } })]), () => NOW * 1000);
    expect((await client.nearestFresh(47.55, -3.12))?.id).toBe('pioupiou-2');
    const empty = createObservationClient(answer([raw('pioupiou-1', {}, { _id: NOW - 3000 })]), () => NOW * 1000);
    expect(await empty.nearestFresh(47.55, -3.12)).toBeNull();
  });

  it('asks a box for the map, widened to half degrees', async () => {
    const fetcher = answer([]);
    await createObservationClient(fetcher, () => NOW * 1000).inBox({ west: -3.21, south: 47.34, east: -2.81, north: 47.66 });
    const q = new URL(fetcher.mock.calls[0][0]).searchParams;
    expect([q.get('within-pt1-lat'), q.get('within-pt1-lon'), q.get('within-pt2-lat'), q.get('within-pt2-lon')]).toEqual(['48', '-2.5', '47', '-3.5']);
  });
});
