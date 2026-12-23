import { describe, expect, it, vi } from 'vitest';
import type { PointClient } from '../../src/data/point-client';
import { planRoute } from '../../src/tools/route';
import { fetchRouteWaves, MAX_WAVE_POINTS, wavePoints } from '../../src/tools/routing/waves';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 22, 0);
const line = (n: number, step = 0.01) => Array.from({ length: n }, (_, i) => ({ lat: 47, lon: -4 + i * step }));
const block = (wave: (number | null)[]) => ({ hourly: { time: wave.map((_, i) => (T0 + i * H) / 1000), wave_height: wave } });
const client = (data: unknown, wait = 0) => {
  const get = vi.fn(async () => (data instanceof Error ? Promise.reject(data) : { data, stale: false, fetchedAt: T0 }));
  return { get, budget: { waitFor: () => wait } } as unknown as PointClient & { get: typeof get };
};
const ask = (c: PointClient, pts = line(2)) => fetchRouteWaves(c, pts, T0, T0 + 5 * H, T0);

describe('waves along a route', () => {
  it('asks a few places only, ends included', () => {
    const p = wavePoints(line(100));
    expect(p).toHaveLength(MAX_WAVE_POINTS);
    expect(p[0]).toEqual(line(100)[0]);
    expect(p[p.length - 1]).toEqual(line(100)[99]);
    expect(wavePoints(line(3))).toHaveLength(3);
  });
  it('gives the height at the nearest place and hour', async () => {
    const w = await ask(client([block([0.5, 0.6, 0.7]), block([1.5, 1.6, 1.7])]));
    expect(w!.at(0, T0 + H + 60_000)).toBe(0.6);
    expect(w!.at(1, T0 + 2 * H)).toBe(1.7);
  });
  it('a missing or finished forecast is unknown, never flat', async () => {
    const w = await ask(client([block([0.5, null, 0.7]), block([1, 1, 1])]));
    expect(w!.at(0, T0 + H)).toBeNull();
    expect(w!.at(0, T0 + 9 * H)).toBeNull();
  });
  it('a harbour with no sea in the model takes the nearest place at sea', async () => {
    const w = await ask(client([block([null, null]), block([1.2, 1.2])]));
    expect(w!.at(0, T0)).toBe(1.2);
  });
  it('but not one far away', async () => {
    const w = await ask(client([block([null, null]), block([1.2, 1.2])]), [{ lat: 47, lon: -4 }, { lat: 49, lon: -4 }]);
    expect(w!.at(0, T0)).toBeNull();
    expect(w!.at(1, T0)).toBe(1.2);
  });
  it('is null when it cannot be had: network, quota, no sea at all', async () => {
    expect(await ask(client(new Error('down')))).toBeNull();
    const busy = client([block([1]), block([1])], 5000);
    expect(await ask(busy)).toBeNull();
    expect(busy.get).not.toHaveBeenCalled();
    expect(await ask(client([block([null]), block([null])]))).toBeNull();
  });
  it('across the 180th meridian, asks real places and reads each side from its own', async () => {
    const samples = planRoute([{ lat: -17, lon: 179.6 }, { lat: -17.2, lon: -179.5 }], T0, 10);
    const c = client(wavePoints(samples).map((p) => block([p.lon > 0 ? 1 : 2])));
    const w = await ask(c, samples);
    const asked = new URL((c.get.mock.calls[0] as unknown[])[0] as string).searchParams.get('longitude')!.split(',').map(Number);
    expect(asked.every((lon) => Math.abs(lon) > 179 && Math.abs(lon) <= 180)).toBe(true);
    expect(w!.at(0, T0)).toBe(1);
    expect(w!.at(samples.length - 1, T0)).toBe(2);
  });
});
