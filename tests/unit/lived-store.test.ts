// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { harvest, LIVED_KEY, readPast, resetLived, storedSamples, toRead } from '../../src/tools/lived-store';
import type { TrackPoint } from '../../src/tools/logbook';
import { BUILTIN_POLARS, chooseBoat, defaultPrefs, savePolarPrefs } from '../../src/tools/polars';
import type { PointClient } from '../../src/data/point-client';
import { HOUR, MIN, record, type Leg } from './lived-helpers';

const boat = BUILTIN_POLARS[1];
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 6, 20, 12);
const T0 = Date.UTC(2026, 6, 18, 9);
class Mem {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
}
const reach: Leg[] = [{ twa: 95, min: 60 }];
const track = (t0 = T0, legs = reach, at?: { lat: number; lon: number }) => record({ polar: boat, share: 0.8, wind: { kn: 12, from: 270 }, t0, legs, at });
const put = (m: Mem, points: TrackPoint[]) => m.setItem('kornog.logbook', JSON.stringify({ recording: false, points: points.map((p) => [p.lat, p.lon, p.t]) }));

/** Open-Meteo for past days: 12 kn from the west; the stream as given (null: none known there). */
function past(stream: number | null = 0.5) {
  const urls: string[] = [];
  const get = vi.fn(async (url: string) => {
    urls.push(url);
    const q = new URL(url).searchParams;
    const from = Date.parse(`${q.get('start_date')}T00:00Z`) / 1000;
    const time = Array.from({ length: 24 * (1 + (Date.parse(q.get('end_date')!) - Date.parse(q.get('start_date')!)) / DAY) }, (_, i) => from + i * 3600);
    const all = (v: number | null) => time.map(() => v);
    const hourly = url.includes('marine') ? { time, ocean_current_velocity: all(stream), ocean_current_direction: all(stream === null ? null : 0) } : { time, wind_speed_10m: all(12), wind_direction_10m: all(270) };
    const list = q.get('latitude')!.split(',').map(() => ({ hourly }));
    return { data: list.length > 1 ? list : list[0], stale: false, fetchedAt: NOW };
  });
  return { client: { get } as unknown as PointClient, get, urls };
}

describe('what is kept of the recorded sails', () => {
  it('reads the wind and the stream of the past hours once, for a rounded place, then keeps no place', async () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    expect(storedSamples(m).length).toBeGreaterThan(5);
    expect(toRead(m, NOW)).toBe(1);
    const p = past();
    expect(await readPast(p.client, m, NOW)).toBe(true);
    expect(p.get).toHaveBeenCalledTimes(2);
    for (const u of p.urls) {
      expect(u).toContain('start_date=2026-07-18');
      for (const v of new URL(u).searchParams.get('latitude')!.split(',')) expect(v).toMatch(/^-?\d+\.\d$/);
    }
    const s = storedSamples(m);
    expect(s.every((x) => x.wind!.kn > 11.9 && x.wind!.from > 269 && x.current!.kn > 0.49)).toBe(true);
    expect(m.map.get(LIVED_KEY)).not.toContain('near');
    // The logbook is still there: read again, nothing is asked again and nothing counts twice
    harvest(m);
    expect(storedSamples(m)).toEqual(s);
    await readPast(p.client, m, NOW);
    expect(p.get).toHaveBeenCalledTimes(2);
  });

  it('outlives the track, and adds the next sail', async () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    const n = storedSamples(m).length;
    put(m, []);
    harvest(m);
    expect(storedSamples(m)).toHaveLength(n);
    put(m, track(T0 + DAY));
    harvest(m);
    expect(storedSamples(m).length).toBeGreaterThan(n + 5);
  });

  it('waits when the network fails, without inventing a wind', async () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    const client = { get: async () => { throw new Error('offline'); } } as unknown as PointClient;
    expect(await readPast(client, m, NOW)).toBe(false);
    expect(storedSamples(m).every((s) => s.wind === undefined)).toBe(true);
    expect(toRead(m, NOW)).toBe(1);
  });

  it('says the stream is unknown where the ocean model has none', async () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    await readPast(past(null).client, m, NOW);
    expect(storedSamples(m).every((s) => s.wind && s.current === null)).toBe(true);
  });

  it('gives up on a sail older than the service remembers', async () => {
    const m = new Mem();
    put(m, track(NOW - 120 * DAY));
    harvest(m);
    const p = past();
    expect(await readPast(p.client, m, NOW)).toBe(true);
    expect(p.get).not.toHaveBeenCalled();
    expect(toRead(m, NOW)).toBe(0);
    expect(storedSamples(m).every((s) => s.wind === null)).toBe(true);
  });

  it('notes the boat of the day, once one was chosen', () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    expect(storedSamples(m)[0].boat).toBeNull();
    savePolarPrefs(chooseBoat(defaultPrefs(), BUILTIN_POLARS[2]), m);
    put(m, [...track(), ...track(T0 + DAY)]);
    harvest(m);
    const s = storedSamples(m);
    expect(s[0].boat).toBeNull();
    expect(s[s.length - 1].boat).toBe('sport-25');
  });

  it('starts again from nothing when asked, though the old track is still in the logbook', () => {
    const m = new Mem();
    put(m, track());
    harvest(m);
    resetLived(m, T0 + 2 * HOUR);
    harvest(m);
    expect(storedSamples(m)).toEqual([]);
    put(m, [...track(), ...track(T0 + DAY)]);
    harvest(m);
    expect(storedSamples(m).length).toBeGreaterThan(5);
  });

  it('in the narrows takes the atlas in the channel itself, and nothing where the stream changes too fast', () => {
    const m = new Mem();
    // A mile or so from the strongest place of the Goulet de Brest: known at once, no request for it
    put(m, track(T0, [{ twa: 0, min: 0 }, { twa: 'stop', min: 1 }, { twa: 95, min: 25 }], { lat: 48.33, lon: -4.565 }));
    harvest(m);
    expect(storedSamples(m).length).toBeGreaterThan(0);
    for (const s of storedSamples(m)) expect(s.current).toBeTruthy();
    const far = new Mem();
    // Entrance of the Gulf of Morbihan: the app knows there is a stream, not how strong
    put(far, track(T0, [{ twa: 95, min: 30 }], { lat: 47.53, lon: -2.918 }));
    harvest(far);
    expect(storedSamples(far)).toEqual([]);
  });

  it('survives a spoilt record and a storage that refuses', () => {
    const m = new Mem();
    m.setItem(LIVED_KEY, '{"samples":[{"t":"x"},4,null]}');
    expect(storedSamples(m)).toEqual([]);
    put(m, track());
    m.setItem = () => { throw new Error('full'); };
    expect(() => harvest(m)).not.toThrow();
    expect(MIN).toBe(60_000);
  });
});
